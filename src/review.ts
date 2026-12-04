// A tela de revisão, no espírito da revisão pós-partida do Chess.com:
// relatório (precisão, nível estimado, nota por fase, contagem de julgamentos),
// gráfico, explicação de cada lance, linhas do motor ao vivo, variações jogadas
// no próprio tabuleiro, "tentar de novo" nos erros, momentos-chave e PGN anotado.

import { Chess, type Square } from "chess.js";
import { analyzer, summarize, type GameSummary } from "./analyzer";
import {
  CLASSIFICATION_INFO,
  CLASSIFICATIONS,
  parseGame,
  positionExpected,
  scoreText,
  whiteExpected,
  type Classification,
  type ParsedGame,
} from "./analysis";
import { attachBoardInput, renderBoard } from "./board";
import { downloadEngine, ENGINES, EngineWorker, liveSpec, LiveEngine, type EngineLine, type LiveUpdate, type PositionAnalysis } from "./engine";
import { engineSettings } from "./settings";
import { renderGraph } from "./graph";
import { h } from "./dom";
import { bookKey, loadBook, type Book } from "./openings";
import { explainMove, PHASE_LABEL } from "./report";
import { loadAnalysis, loadGame, prefs } from "./store";

const MARKED: Classification[] = ["brilliant", "great", "miss", "mistake", "blunder"];
const BAD: Classification[] = ["inaccuracy", "mistake", "miss", "blunder"];
const KEY_MOMENTS: Classification[] = ["brilliant", "great", "inaccuracy", "mistake", "miss", "blunder"];
const QUIET: Classification[] = ["best", "excellent", "good", "book", "forced"];
const NAG: Partial<Record<Classification, string>> = {
  brilliant: "$3",
  great: "$1",
  inaccuracy: "$6",
  mistake: "$2",
  miss: "$2",
  blunder: "$4",
};

interface VarMove {
  san: string;
  uci: string;
  fen: string;
  from: Square;
  to: Square;
  color: "w" | "b";
  number: number;
}

interface Variation {
  /** Índice da posição da partida de onde a variação sai. */
  base: number;
  moves: VarMove[];
  /** Quantos lances da variação estão na tela. */
  shown: number;
}

interface Retry {
  /** O lance da partida que se tenta melhorar. */
  plyIndex: number;
  message: string;
  tone: "info" | "good" | "bad";
  solved: boolean;
  busy: boolean;
}

export function showReview(app: HTMLElement, id: string): () => void {
  const stored = loadGame(id);
  if (!stored) {
    app.replaceChildren(
      h(
        "section",
        { class: "card" },
        h("h2", {}, "Partida não encontrada"),
        h("p", {}, "Ela não está guardada neste navegador. Abra-a de novo pela lista de partidas."),
        h("a", { href: "#/" }, "Voltar ao início"),
      ),
    );
    return () => {};
  }

  const game: ParsedGame = parseGame(stored.pgn);
  const headers = game.headers;
  const n = game.plies.length;
  const me = prefs.username.toLowerCase();

  let cursor = n;
  let flipped = me !== "" && (headers.Black ?? "").toLowerCase() === me;
  let summary: GameSummary | null = null;
  let positions: (PositionAnalysis | null)[] = game.fens.map(() => null);
  let book: Book = {};
  let variation: Variation | null = null;
  let retry: Retry | null = null;
  let selected: Square | undefined;
  let engineOn = true;
  let live: LiveUpdate | null = null;
  const liveEngine = new LiveEngine(3, 22);
  let checker: EngineWorker | null = null;

  // MARK: Elementos fixos

  const topPlayer = h("div", { class: "player-bar" });
  const bottomPlayer = h("div", { class: "player-bar" });
  const boardHost = h("div", { class: "board-host" });
  const evalFill = h("div", { class: "eval-fill" });
  const evalText = h("span", { class: "eval-text" });
  const evalBar = h("div", { class: "eval-bar" }, evalFill, evalText);
  const headHost = h("div", {});
  const progressHost = h("div", { class: "progress-host" });
  const reportHost = h("div", { class: "report" });
  const graphHost = h("div", { class: "graph-host" });
  const coachHost = h("div", { class: "coach" });
  const engineHost = h("div", { class: "engine" });
  const movesHost = h("div", { class: "moves" });
  const exportHost = h("div", { class: "export" });

  const navButton = (label: string, title: string, action: () => void) => {
    const button = h("button", { class: "nav", title, "aria-label": title }, label);
    button.addEventListener("click", action);
    return button;
  };
  const nav = h(
    "div",
    { class: "nav-row" },
    navButton("⏮", "Início", () => seek(0)),
    navButton("◀", "Lance anterior", back),
    navButton("▶", "Próximo lance", forward),
    navButton("⏭", "Fim", () => seek(n)),
    navButton("⇅", "Virar tabuleiro", () => {
      flipped = !flipped;
      render();
    }),
  );

  const settings = engineSettings(() => {
    analyzer.enqueue(id, true);
    liveFen = "";
    refresh();
  });

  app.replaceChildren(
    h(
      "div",
      { class: "review" },
      h(
        "div",
        { class: "board-col" },
        topPlayer,
        h("div", { class: "board-wrap" }, evalBar, boardHost),
        bottomPlayer,
        nav,
      ),
      h(
        "div",
        { class: "side" },
        h("section", { class: "card" }, headHost, settings, progressHost),
        h("section", { class: "card" }, reportHost, graphHost),
        h("section", { class: "card" }, coachHost),
        h("section", { class: "card" }, engineHost),
        h("section", { class: "card" }, movesHost, exportHost),
      ),
    ),
  );

  // MARK: Estado derivado

  /** A posição na tela. */
  function displayFen(): string {
    if (retry) return game.fens[retry.plyIndex];
    if (variation) return variation.shown ? variation.moves[variation.shown - 1].fen : game.fens[variation.base];
    return game.fens[cursor];
  }

  function refresh() {
    const analysis = loadAnalysis(id);
    if (analysis && analysis.positions.length === game.fens.length) positions = analysis.positions;
    summary = summarize(game, positions, book);
    render();
  }

  function seek(index: number) {
    variation = null;
    retry = null;
    selected = undefined;
    cursor = Math.max(0, Math.min(n, index));
    render();
    movesHost.querySelector(".current")?.scrollIntoView({ block: "nearest" });
  }

  function back() {
    if (retry) return;
    if (variation) {
      if (variation.shown > 0) variation.shown--;
      else {
        seek(variation.base);
        return;
      }
      selected = undefined;
      render();
      return;
    }
    seek(cursor - 1);
  }

  function forward() {
    if (retry) return;
    if (variation) {
      if (variation.shown < variation.moves.length) variation.shown++;
      selected = undefined;
      render();
      return;
    }
    seek(cursor + 1);
  }

  // MARK: Lances no tabuleiro

  function legalTargets(fen: string, from: Square): Square[] {
    const chess = new Chess(fen);
    return chess.moves({ square: from, verbose: true }).map((m) => m.to);
  }

  function canMove(fen: string, square: Square): boolean {
    const chess = new Chess(fen);
    const piece = chess.get(square);
    if (!piece || piece.color !== chess.turn()) return false;
    if (retry && (retry.solved || retry.busy)) return false;
    return true;
  }

  function tryMove(from: Square, to: Square) {
    const fen = displayFen();
    const chess = new Chess(fen);
    let move;
    try {
      move = chess.move({ from, to, promotion: "q" });
    } catch {
      selected = undefined;
      render();
      return;
    }
    selected = undefined;
    const uci = move.lan;
    if (retry) {
      void checkRetry(uci, move.san);
      return;
    }
    if (!variation && game.plies[cursor]?.uci === uci) {
      seek(cursor + 1);
      return;
    }
    const base = variation ?? { base: cursor, moves: [], shown: 0 };
    const kept = base.moves.slice(0, base.shown);
    kept.push(toVarMove(move));
    variation = { base: base.base, moves: kept, shown: kept.length };
    render();
  }

  function toVarMove(move: { san: string; lan: string; after: string; from: Square; to: Square; color: "w" | "b"; before: string }): VarMove {
    return {
      san: move.san,
      uci: move.lan,
      fen: move.after,
      from: move.from,
      to: move.to,
      color: move.color,
      number: Number(move.before.split(" ")[5]),
    };
  }

  /** Abre uma variação com os lances de uma linha do motor. */
  function openLine(baseIndex: number, pv: string[], upTo: number) {
    const chess = new Chess(game.fens[baseIndex]);
    const moves: VarMove[] = [];
    for (const uci of pv) {
      try {
        moves.push(toVarMove(chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] })));
      } catch {
        break;
      }
    }
    retry = null;
    variation = { base: baseIndex, moves, shown: Math.min(upTo, moves.length) };
    selected = undefined;
    render();
  }

  /** Abre uma linha a partir da posição que está na tela (pode estar numa variação). */
  function openLineHere(pv: string[], upTo: number) {
    if (!variation) {
      openLine(cursor, pv, upTo);
      return;
    }
    const chess = new Chess(displayFen());
    const moves = variation.moves.slice(0, variation.shown);
    for (const uci of pv.slice(0, upTo)) {
      try {
        moves.push(toVarMove(chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] })));
      } catch {
        break;
      }
    }
    variation = { base: variation.base, moves, shown: moves.length };
    render();
  }

  attachBoardInput(boardHost, () => flipped, {
    onDown(square) {
      const fen = displayFen();
      if (selected && selected !== square && legalTargets(fen, selected).includes(square)) {
        tryMove(selected, square);
        return false;
      }
      if (canMove(fen, square)) {
        selected = square;
        render();
        return true;
      }
      if (selected) {
        selected = undefined;
        render();
      }
      return false;
    },
    onDrop(from, to) {
      tryMove(from, to);
    },
  });

  // MARK: Tentar de novo

  function startRetry(plyIndex: number) {
    variation = null;
    selected = undefined;
    const color = game.plies[plyIndex].color === "w" ? "brancas" : "pretas";
    retry = {
      plyIndex,
      message: `Encontre um lance melhor para as ${color}.`,
      tone: "info",
      solved: false,
      busy: false,
    };
    render();
  }

  async function checkRetry(uci: string, san: string) {
    if (!retry) return;
    const plyIndex = retry.plyIndex;
    const ply = game.plies[plyIndex];
    const before = positions[plyIndex];
    const best = before?.lines[0];
    if (!before || !best) return;
    const mover = (white: number) => (ply.color === "w" ? white : 1 - white);
    const expectedBest = mover(positionExpected(ply.fenBefore, before));

    if (best.pv[0] === uci) {
      retry = { ...retry, solved: true, tone: "good", message: `Isso! ${san} é o melhor lance.` };
      render();
      return;
    }
    retry = { ...retry, busy: true, tone: "info", message: `Conferindo ${san}…` };
    render();
    const chess = new Chess(ply.fenBefore);
    chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] ?? "q" });
    checker ??= new EngineWorker();
    const result = await checker.analyze(chess.fen(), { depth: Math.min(prefs.depth, 16), movetime: 3000, multipv: 1 });
    if (!retry || retry.plyIndex !== plyIndex) return;
    const expected = mover(chess.isCheckmate() ? (ply.color === "w" ? 1 : 0) : result.lines[0] ? whiteExpected(result.lines[0].score) : 0.5);
    const loss = Math.max(0, expectedBest - expected);
    if (loss <= 0.02) {
      retry = { ...retry, busy: false, solved: true, tone: "good", message: `Muito bem! ${san} também funciona.` };
    } else if (loss <= 0.05) {
      retry = { ...retry, busy: false, solved: true, tone: "good", message: `${san} é bom. O melhor era ${sanOf(ply.fenBefore, best.pv[0])}.` };
    } else {
      const label = loss <= 0.1 ? "uma imprecisão" : loss <= 0.2 ? "um erro" : "uma capivarada";
      retry = { ...retry, busy: false, tone: "bad", message: `${san} seria ${label}. Tente de novo.` };
    }
    render();
  }

  // MARK: Motor ao vivo

  let liveFen = "";
  let liveFrame = 0;
  function syncLiveEngine() {
    const fen = displayFen();
    // Enquanto a partida é analisada, o motor ao vivo espera: os dois
    // disputariam os mesmos núcleos.
    const wanted = engineOn && !retry && !analyzing() ? fen : "";
    if (wanted === liveFen) return;
    liveFen = wanted;
    live = null;
    if (!wanted) {
      liveEngine.stop();
      return;
    }
    if (new Chess(fen).isGameOver()) {
      liveEngine.stop();
      return;
    }
    // O motor completo só abre depois do download (o mesmo da análise).
    const flavor = prefs.engine;
    void downloadEngine(liveSpec(flavor), () => {}).then(() => {
      if (liveFen !== wanted) return;
      liveEngine.setFlavor(flavor);
      startLive(wanted);
    });
  }

  function analyzing() {
    const status = analyzer.status(id)?.status;
    return status === "running" || status === "queued";
  }

  function startLive(fen: string) {
    liveEngine.analyze(fen, (update) => {
      if (update.fen !== liveFen) return;
      live = update;
      cancelAnimationFrame(liveFrame);
      liveFrame = requestAnimationFrame(() => {
        renderEngine();
        if (variation) renderEvalBar();
        if (variation) renderBoardOnly();
      });
    });
  }

  // MARK: Render

  function render() {
    syncLiveEngine();
    renderBoardOnly();
    renderEvalBar();
    renderPlayers();
    renderHead();
    renderProgress();
    renderReport();
    renderGraphNow();
    renderCoach();
    renderEngine();
    renderMoves();
    renderExport();
  }

  function renderBoardOnly() {
    const fen = displayFen();
    let lastMove: { from: Square; to: Square } | undefined;
    let badge: { square: Square; symbol: string; color: string } | undefined;
    let arrow: string | undefined;
    let extraArrows: { uci: string; className: string }[] = [];

    if (retry) {
      const prev = retry.plyIndex > 0 ? game.plies[retry.plyIndex - 1] : undefined;
      lastMove = prev ? { from: prev.from, to: prev.to } : undefined;
      if (retry.solved) arrow = positions[retry.plyIndex]?.lines[0]?.pv[0];
    } else if (variation) {
      const last = variation.shown ? variation.moves[variation.shown - 1] : undefined;
      const prev = !last && variation.base > 0 ? game.plies[variation.base - 1] : undefined;
      lastMove = last ? { from: last.from, to: last.to } : prev ? { from: prev.from, to: prev.to } : undefined;
      const best = live?.lines[0]?.pv[0];
      if (best && engineOn) extraArrows = [{ uci: best, className: "arrow-engine" }];
    } else {
      const ply = cursor > 0 ? game.plies[cursor - 1] : undefined;
      const review = ply ? summary?.reviews[cursor - 1] : undefined;
      const info = review ? CLASSIFICATION_INFO[review.classification] : undefined;
      lastMove = ply ? { from: ply.from, to: ply.to } : undefined;
      badge = ply && info ? { square: ply.to, symbol: info.symbol, color: info.color } : undefined;
      arrow = review && BAD.includes(review.classification) ? review.bestLine?.pv[0] : undefined;
    }

    renderBoard(boardHost, {
      fen,
      flipped,
      lastMove,
      badge,
      arrow,
      extraArrows,
      selected,
      targets: selected ? legalTargets(fen, selected) : undefined,
    });
  }

  function currentScore(): { white: number | null; label: string } {
    if (variation || retry) {
      const fen = displayFen();
      const chess = new Chess(fen);
      if (chess.isCheckmate()) return { white: chess.turn() === "w" ? 0 : 1, label: chess.turn() === "w" ? "0-1" : "1-0" };
      if (chess.isDraw()) return { white: 0.5, label: "½" };
      const score = live?.lines[0]?.score;
      if (!score) return { white: null, label: "…" };
      return { white: whiteExpected(score), label: scoreText(score).replace("+", "") };
    }
    const white = summary?.whiteExpected[cursor] ?? null;
    const score = positions[cursor]?.lines[0]?.score;
    if (white === null || !score) return { white, label: "…" };
    if ("mate" in score && score.mate === 0) return { white, label: game.fens[cursor].split(" ")[1] === "w" ? "0-1" : "1-0" };
    return { white, label: scoreText(score).replace("+", "") };
  }

  function renderEvalBar() {
    const { white, label } = currentScore();
    const shown = white ?? 0.5;
    evalFill.style.height = `${shown * 100}%`;
    evalBar.classList.toggle("flipped", flipped);
    evalText.textContent = label;
    evalText.className = `eval-text ${shown >= 0.5 ? "on-white" : "on-black"}`;
  }

  function renderPlayers() {
    const position = variation ? variation.base : retry ? retry.plyIndex : cursor;
    const clockAt = (color: "w" | "b") => {
      for (let i = position - 1; i >= 0; i--) if (game.plies[i].color === color) return game.plies[i].clock;
      return undefined;
    };
    const bar = (color: "w" | "b") => {
      const name = color === "w" ? headers.White : headers.Black;
      const elo = color === "w" ? headers.WhiteElo : headers.BlackElo;
      const acc = summary?.complete ? (color === "w" ? summary.accuracy.white : summary.accuracy.black) : null;
      const clock = clockAt(color);
      return [
        h("span", { class: `dot ${color === "w" ? "white" : "black"}` }),
        h("strong", {}, name ?? (color === "w" ? "Brancas" : "Pretas")),
        elo ? h("span", { class: "muted" }, ` (${elo})`) : "",
        acc !== null ? h("span", { class: "acc", title: "Precisão" }, acc.toFixed(1)) : "",
        clock ? h("span", { class: "clock" }, clock.replace(/\.\d+$/, "")) : "",
      ];
    };
    topPlayer.replaceChildren(...bar(flipped ? "w" : "b"));
    bottomPlayer.replaceChildren(...bar(flipped ? "b" : "w"));
  }

  function renderHead() {
    const opening = summary?.openingName ?? openingFromHeaders(headers);
    headHost.replaceChildren(
      h("h2", {}, `${headers.White ?? "Brancas"} × ${headers.Black ?? "Pretas"}`),
      h("p", { class: "muted" }, [opening, headers.Result, formatDate(headers.Date)].filter(Boolean).join(" · ")),
      stored!.url ? h("a", { href: stored!.url, target: "_blank", rel: "noopener" }, "Ver no Chess.com ↗") : "",
    );
  }

  function renderProgress() {
    const progress = analyzer.status(id);
    const active = progress && progress.status !== "done";
    if (summary?.complete && !active) {
      progressHost.replaceChildren();
      return;
    }
    if (progress?.status === "error") {
      progressHost.replaceChildren(h("p", { class: "error small" }, progress.error ?? "Falha na análise."));
      return;
    }
    const done = summary && !summary.complete ? summary.whiteExpected.filter((v) => v !== null).length : 0;
    const total = game.fens.length;
    let percent = Math.floor((done / total) * 100);
    let label: string;
    if (progress?.download) {
      const mb = (bytes: number) => (bytes / 1048576).toFixed(0);
      const { loaded, total: size } = progress.download;
      const expected = size || ENGINES[prefs.engine].megabytes * 1048576;
      percent = Math.min(100, Math.floor((loaded / expected) * 100));
      label = `Baixando o motor: ${mb(loaded)} de ~${mb(expected)} MB (só na primeira vez)`;
    } else if (progress?.starting) {
      label = "Preparando o motor… (alguns segundos no completo)";
    } else if (progress?.status === "queued") {
      label = "Na fila, esperando outra partida terminar…";
    } else {
      label = `Analisando: ${done} de ${total} posições · ${analyzer.description}`;
    }
    progressHost.replaceChildren(
      h("div", { class: "progress" }, h("div", { class: "progress-fill", style: `width:${percent}%` })),
      h("p", { class: "muted small" }, label),
    );
  }

  function icon(c: Classification, big = false) {
    const info = CLASSIFICATION_INFO[c];
    return h("span", { class: `icon ${big ? "big" : ""}`, style: `background:${info.color}`, title: info.label }, info.symbol);
  }

  function renderReport() {
    if (!summary) return;
    const s = summary;
    const counts = (color: "w" | "b") => {
      const result: Partial<Record<Classification, number>> = {};
      game.plies.forEach((ply, i) => {
        const r = s.reviews[i];
        if (ply.color === color && r) result[r.classification] = (result[r.classification] ?? 0) + 1;
      });
      return result;
    };
    const w = counts("w");
    const b = counts("b");
    const acc = s.complete ? s.accuracy : null;
    const phaseCell = (color: "w" | "b", phase: 0 | 1 | 2) => {
      const rating = s.complete ? s.phaseRatings[color][phase] : null;
      return h("td", {}, rating ? icon(rating.classification) : h("span", { class: "muted" }, "—"));
    };
    const shownClasses = CLASSIFICATIONS.filter((c) => c !== "forced" || w[c] || b[c]);
    reportHost.replaceChildren(
      h(
        "table",
        { class: "summary-table" },
        h(
          "thead",
          {},
          h("tr", {}, h("th", {}, ""), h("th", {}, headers.White ?? "Brancas"), h("th", {}, headers.Black ?? "Pretas")),
        ),
        h(
          "tbody",
          {},
          h(
            "tr",
            { class: "acc-row" },
            h("td", {}, "Precisão"),
            h("td", {}, acc ? acc.white.toFixed(1) : "…"),
            h("td", {}, acc ? acc.black.toFixed(1) : "…"),
          ),
          h(
            "tr",
            { class: "rating-row" },
            h("td", { title: "Estimativa a partir da perda média em centipeões. É uma aproximação." }, "Nível na partida*"),
            h("td", {}, s.rating.white ? String(s.rating.white) : "…"),
            h("td", {}, s.rating.black ? String(s.rating.black) : "…"),
          ),
          ...([0, 1, 2] as const).map((phase) =>
            h("tr", { class: "phase-row" }, h("td", {}, PHASE_LABEL[phase]), phaseCell("w", phase), phaseCell("b", phase)),
          ),
          h("tr", { class: "spacer" }, h("td", { colspan: 3 })),
          ...shownClasses.map((c) => {
            const info = CLASSIFICATION_INFO[c];
            return h(
              "tr",
              {},
              h("td", {}, icon(c), info.label),
              h("td", { style: w[c] ? `color:${info.color}` : "" }, String(w[c] ?? 0)),
              h("td", { style: b[c] ? `color:${info.color}` : "" }, String(b[c] ?? 0)),
            );
          }),
        ),
      ),
    );
  }

  function renderGraphNow() {
    renderGraph(
      graphHost,
      game.fens.map((_, i) => {
        const r = i > 0 ? summary?.reviews[i - 1] : undefined;
        return {
          white: summary?.whiteExpected[i] ?? null,
          marker: r && MARKED.includes(r.classification) ? CLASSIFICATION_INFO[r.classification].color : undefined,
        };
      }),
      variation ? variation.base : retry ? retry.plyIndex : cursor,
      seek,
    );
  }

  function keyMoments(): number[] {
    if (!summary) return [];
    const result: number[] = [];
    summary.reviews.forEach((r, i) => {
      if (r && KEY_MOMENTS.includes(r.classification)) result.push(i + 1);
    });
    return result;
  }

  function lineButtons(baseFen: string, pv: string[], onPick: (upTo: number) => void, max = 10) {
    const chess = new Chess(baseFen);
    const out: HTMLElement[] = [];
    pv.slice(0, max).forEach((uci, k) => {
      let move;
      try {
        move = chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
      } catch {
        return;
      }
      const number = move.before.split(" ")[5];
      const label = move.color === "w" ? `${number}. ${move.san}` : k === 0 ? `${number}… ${move.san}` : move.san;
      const button = h("button", { class: "pv-move" }, label);
      button.addEventListener("click", () => onPick(k + 1));
      out.push(button);
    });
    return h("span", { class: "pv" }, ...out);
  }

  function renderCoach() {
    const moments = keyMoments();
    const momentNav = () => {
      const position = variation ? variation.base : cursor;
      const prev = [...moments].reverse().find((m) => m < position);
      const next = moments.find((m) => m > position);
      const prevButton = h("button", { class: "secondary small-btn", disabled: prev === undefined }, "◀ Momento anterior");
      const nextButton = h("button", { class: "secondary small-btn", disabled: next === undefined }, "Próximo momento ▶");
      prevButton.addEventListener("click", () => prev !== undefined && seek(prev));
      nextButton.addEventListener("click", () => next !== undefined && seek(next));
      return h("div", { class: "coach-actions" }, prevButton, nextButton);
    };

    if (retry) {
      const r = retry;
      const ply = game.plies[r.plyIndex];
      const showButton = h("button", { class: "secondary small-btn" }, r.solved ? "Ver a linha" : "Mostrar solução");
      showButton.addEventListener("click", () => {
        const best = positions[r.plyIndex]?.lines[0];
        if (best) openLine(r.plyIndex, best.pv, 1);
      });
      const exit = h("button", { class: "secondary small-btn" }, "Voltar à partida");
      exit.addEventListener("click", () => seek(r.plyIndex + 1));
      coachHost.replaceChildren(
        h("h3", {}, `Tentar de novo: ${ply.moveNumber}${ply.color === "w" ? "." : "…"}`),
        h("p", { class: `retry-msg ${r.tone}` }, r.message),
        h("p", { class: "muted small" }, `Na partida foi jogado ${ply.san}. Mova uma peça no tabuleiro.`),
        h("div", { class: "coach-actions" }, showButton, exit),
      );
      return;
    }

    if (variation) {
      const v = variation;
      const baseLabel =
        v.base === 0 ? "da posição inicial" : `depois de ${game.plies[v.base - 1].moveNumber}${game.plies[v.base - 1].color === "w" ? "." : "…"} ${game.plies[v.base - 1].san}`;
      const moves = v.moves.map((m, k) => {
        const label = m.color === "w" ? `${m.number}. ${m.san}` : k === 0 ? `${m.number}… ${m.san}` : m.san;
        const button = h("button", { class: `pv-move ${k + 1 === v.shown ? "current" : ""}` }, label);
        button.addEventListener("click", () => {
          variation = { ...v, shown: k + 1 };
          render();
        });
        return button;
      });
      const exit = h("button", { class: "primary small-btn" }, "Voltar à partida");
      exit.addEventListener("click", () => seek(v.base));
      coachHost.replaceChildren(
        h("h3", {}, "Variação"),
        h("p", { class: "muted small" }, `Explorando ${baseLabel}. Jogue lances no tabuleiro; o motor avalia cada um.`),
        h("p", { class: "pv" }, ...moves),
        h("div", { class: "coach-actions" }, exit),
      );
      return;
    }

    if (cursor === 0) {
      const first = moments[0];
      const start = h("button", { class: "primary small-btn", disabled: first === undefined }, "Ir ao primeiro momento-chave");
      start.addEventListener("click", () => first !== undefined && seek(first));
      coachHost.replaceChildren(
        h("p", {}, "Posição inicial. Use ◀ ▶ (ou as setas do teclado) para andar pela partida, ou pule direto para os momentos que decidiram o jogo."),
        h("div", { class: "coach-actions" }, start),
      );
      return;
    }

    const ply = game.plies[cursor - 1];
    const review = summary?.reviews[cursor - 1];
    const notation = `${ply.moveNumber}${ply.color === "w" ? "." : "…"} ${ply.san}`;
    const before = positions[cursor - 1];
    const after = positions[cursor];
    if (!review || !before || !after) {
      coachHost.replaceChildren(h("p", {}, h("strong", {}, notation), h("span", { class: "muted" }, " — aguardando o motor…")));
      return;
    }
    const info = CLASSIFICATION_INFO[review.classification];
    const opening = book[bookKey(ply.fenAfter)]?.[1];
    const sentences = explainMove(ply, review, before, after, summary!.whiteExpected[cursor] ?? 0.5, opening);
    const children: (Node | string)[] = [
      h("p", { class: "verdict" }, icon(review.classification, true), h("strong", {}, notation), ` ${info.phrase}.`, h("span", { class: "score" }, scoreText(review.scoreAfter))),
      ...sentences.map((text) => h("p", { class: "coach-text" }, text)),
    ];
    if (review.bestLine?.pv.length && !["book", "forced"].includes(review.classification)) {
      children.push(
        h(
          "div",
          { class: "best-line" },
          h("span", { class: "muted" }, "Melhor era "),
          h("strong", {}, sanOf(ply.fenBefore, review.bestLine.pv[0])),
          review.bestScore ? h("span", { class: "muted" }, ` (${scoreText(review.bestScore)})`) : "",
          h("div", {}, lineButtons(ply.fenBefore, review.bestLine.pv, (upTo) => openLine(cursor - 1, review.bestLine!.pv, upTo), 10)),
        ),
      );
    }
    const actions: HTMLElement[] = [];
    if (BAD.includes(review.classification)) {
      const again = h("button", { class: "primary small-btn" }, "Tentar de novo");
      again.addEventListener("click", () => startRetry(cursor - 1));
      actions.push(again);
    }
    children.push(h("div", { class: "coach-actions" }, ...actions), momentNav());
    coachHost.replaceChildren(...children);
  }

  function renderEngine() {
    const toggle = h("input", { type: "checkbox", checked: engineOn, "aria-label": "Ligar motor" });
    toggle.addEventListener("change", () => {
      engineOn = toggle.checked;
      render();
    });
    const head = h(
      "div",
      { class: "engine-head" },
      h("label", { class: "switch" }, toggle, h("span", {}, "Motor")),
      h(
        "span",
        { class: "muted small" },
        retry
          ? "pausado durante o desafio"
          : !engineOn
            ? "desligado"
            : analyzing()
              ? "volta quando a análise da partida terminar"
              : new Chess(displayFen()).isGameOver()
              ? ""
              : live
                ? `${ENGINES[prefs.engine].label} · prof. ${live.depth}`
                : "calculando…",
      ),
    );
    if (!engineOn || retry || analyzing()) {
      engineHost.replaceChildren(head);
      return;
    }
    const fen = displayFen();
    const chess = new Chess(fen);
    if (chess.isGameOver()) {
      engineHost.replaceChildren(head, h("p", { class: "muted small" }, chess.isCheckmate() ? "Xeque-mate." : "Fim de partida."));
      return;
    }
    const lines: EngineLine[] = live?.fen === fen ? live.lines : [];
    engineHost.replaceChildren(
      head,
      ...lines.map((line) =>
        h(
          "div",
          { class: "engine-line" },
          h("span", { class: `engine-score ${whiteExpected(line.score) >= 0.5 ? "pos" : "neg"}` }, scoreText(line.score)),
          lineButtons(fen, line.pv, (upTo) => openLineHere(line.pv, upTo), 12),
        ),
      ),
    );
  }

  function renderMoves() {
    const rows: HTMLElement[] = [];
    for (let i = 0; i < n; i++) {
      const ply = game.plies[i];
      if (ply.color === "b" && rows.length) {
        rows[rows.length - 1].append(moveCell(i));
        continue;
      }
      const row = h("div", { class: "move-row" }, h("span", { class: "num" }, `${ply.moveNumber}.`));
      if (ply.color === "b") row.append(h("span", { class: "move empty" }, "…"));
      row.append(moveCell(i));
      rows.push(row);
    }
    movesHost.replaceChildren(...rows);
  }

  function moveCell(i: number) {
    const ply = game.plies[i];
    const review = summary?.reviews[i];
    const showIcon = review && !QUIET.includes(review.classification);
    const active = !variation && !retry && cursor === i + 1;
    const cell = h(
      "button",
      { class: `move ${active ? "current" : ""} ${variation?.base === i + 1 ? "branch" : ""}` },
      showIcon && review ? icon(review.classification) : "",
      ply.san,
    );
    cell.addEventListener("click", () => seek(i + 1));
    return cell;
  }

  function renderExport() {
    if (!summary?.complete) {
      exportHost.replaceChildren();
      return;
    }
    const copy = h("button", { class: "secondary small-btn" }, "Copiar PGN anotado");
    copy.addEventListener("click", async () => {
      await navigator.clipboard.writeText(annotatedPgn());
      copy.textContent = "Copiado!";
      setTimeout(() => (copy.textContent = "Copiar PGN anotado"), 1500);
    });
    const download = h("button", { class: "secondary small-btn" }, "Baixar PGN");
    download.addEventListener("click", () => {
      const blob = new Blob([annotatedPgn()], { type: "application/x-chess-pgn" });
      const link = h("a", { href: URL.createObjectURL(blob), download: `${headers.White ?? "brancas"}-x-${headers.Black ?? "pretas"}.pgn` });
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    });
    exportHost.replaceChildren(h("div", { class: "coach-actions" }, copy, download));
  }

  function annotatedPgn(): string {
    const s = summary!;
    const tags = { ...headers, Annotator: "Lance a Lance (Stockfish 19)" };
    const lines = Object.entries(tags).map(([k, v]) => `[${k} "${String(v).replace(/"/g, "'")}"]`);
    const body: string[] = [];
    game.plies.forEach((ply, i) => {
      const r = s.reviews[i];
      if (ply.color === "w") body.push(`${ply.moveNumber}.`);
      else if (i === 0) body.push(`${ply.moveNumber}...`);
      body.push(ply.san);
      if (r && NAG[r.classification]) body.push(NAG[r.classification]!);
      const evalText = r ? pgnEval(r.scoreAfter) : "";
      const notes: string[] = [];
      if (evalText) notes.push(`[%eval ${evalText}]`);
      if (r) notes.push(CLASSIFICATION_INFO[r.classification].label + ".");
      if (r && BAD.includes(r.classification) && r.bestLine) notes.push(`Melhor era ${sanOf(ply.fenBefore, r.bestLine.pv[0])}.`);
      if (notes.length) body.push(`{ ${notes.join(" ")} }`);
    });
    body.push(headers.Result ?? "*");
    return `${lines.join("\n")}\n\n${wrap(body.join(" "))}\n`;
  }

  // MARK: Teclado, progresso, livro

  const onKey = (event: KeyboardEvent) => {
    if ((event.target as HTMLElement).closest("input, textarea, select")) return;
    if (event.key === "ArrowLeft") back();
    else if (event.key === "ArrowRight") forward();
    else if (event.key === "Home") seek(0);
    else if (event.key === "End") seek(n);
    else if (event.key === "Escape" && (variation || retry)) seek(variation ? variation.base : retry!.plyIndex + 1);
    else if (event.key === "f") {
      flipped = !flipped;
      render();
    } else return;
    event.preventDefault();
  };
  window.addEventListener("keydown", onKey);

  let frame = 0;
  const onProgress = (event: Event) => {
    if ((event as CustomEvent).detail !== id) return;
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(refresh);
  };
  analyzer.addEventListener("progress", onProgress);

  // Na fila antes do primeiro render: o motor ao vivo só abre depois da análise.
  analyzer.enqueue(id, true);
  refresh();
  void loadBook().then((loaded) => {
    book = loaded;
    refresh();
  });

  return () => {
    window.removeEventListener("keydown", onKey);
    analyzer.removeEventListener("progress", onProgress);
    liveEngine.dispose();
    checker?.terminate();
  };
}

function sanOf(fen: string, uci: string): string {
  try {
    return new Chess(fen).move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] }).san;
  } catch {
    return uci;
  }
}

function pgnEval(score: { cp: number } | { mate: number }): string {
  if ("mate" in score) return score.mate === 0 ? "" : `#${score.mate}`;
  return (score.cp / 100).toFixed(2);
}

function wrap(text: string, width = 80): string {
  const out: string[] = [];
  let line = "";
  for (const word of text.split(" ")) {
    if (line && line.length + word.length + 1 > width) {
      out.push(line);
      line = word;
    } else line = line ? `${line} ${word}` : word;
  }
  if (line) out.push(line);
  return out.join("\n");
}

function openingFromHeaders(headers: Record<string, string>): string {
  if (headers.Opening) return headers.Opening;
  const url = headers.ECOUrl;
  if (!url) return headers.ECO ?? "";
  const slug = url.split("/").pop() ?? "";
  // "Queens-Gambit-Declined-Charousek-Variation...9.Bh4-Nbd7": o nome vai até
  // onde começam os lances.
  return decodeURIComponent(slug)
    .replace(/\.\.\..*$/, "")
    .replace(/-\d+\..*$/, "")
    .replace(/-/g, " ");
}

function formatDate(date?: string): string {
  if (!date || date.includes("?")) return "";
  const [y, m, d] = date.split(".");
  return `${d}/${m}/${y}`;
}
