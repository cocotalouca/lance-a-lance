// A tela de revisão, no formato da revisão pós-partida do Chess.com: tabuleiro
// à esquerda com a barra de avaliação; à direita um painel de altura fixa com
// duas vistas.
//   Resumo: o treinador comenta a partida, gráfico, precisão, contagem de
//           julgamentos, nível estimado, nota por fase e "Começar revisão".
//   Revisão: o treinador explica cada lance, linhas do motor, gráfico, lista de
//            lances, e embaixo "Melhor", "Tentar de novo", "Próximo" e a navegação.
//
// Desempenho: o tabuleiro move só as peças que mudaram; a lista de lances, o
// gráfico e o resumo só são refeitos quando a análise muda (andar pela partida
// troca apenas o destaque); o motor ao vivo e o progresso da análise redesenham
// no máximo algumas vezes por segundo.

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
import { Board, pieceUrl, type Arrow } from "./board";
import { downloadEngine, ENGINES, EngineWorker, liveSpec, LiveEngine, type LiveUpdate, type PositionAnalysis } from "./engine";
import { engineSettings } from "./settings";
import { clockSeconds, EvalGraph, TimeChart } from "./graph";
import { h } from "./dom";
import { classIcon, uiIcon } from "./icons";
import { bookKey, loadBook, type Book } from "./openings";
import { explainMove, PHASE_LABEL } from "./report";
import { playSound, soundForSan } from "./sound";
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
const VALUE: Record<string, number> = { p: 1, n: 3, b: 3, r: 5, q: 9 };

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

const fmt = (value: number) => value.toFixed(1).replace(".", ",");
const RATING_NOTE =
  "*Estimativa: parte do rating de cada jogador e ajusta pela precisão na partida, comparada com a precisão típica de cada faixa de rating (medida em 11 mil partidas públicas do Chess.com). Uma partida só diz pouco.";

export function showReview(app: HTMLElement, id: string): () => void {
  const stored = loadGame(id);
  if (!stored) {
    app.replaceChildren(
      h(
        "section",
        { class: "card narrow" },
        h("h2", {}, "Partida não encontrada"),
        h("p", {}, "Ela não está guardada neste navegador. Abra-a de novo pela lista de partidas."),
        h("a", { class: "btn", href: "#/" }, "Voltar ao início"),
      ),
    );
    return () => {};
  }

  const game: ParsedGame = parseGame(stored.pgn);
  const headers = game.headers;
  const n = game.plies.length;
  const me = prefs.username.toLowerCase();
  // Partida abandonada no primeiro lance: um dos lados pode não ter jogado nada,
  // e aí não há precisão para mostrar (não é 0,0).
  const played = { w: game.plies.filter((p) => p.color === "w").length, b: game.plies.filter((p) => p.color === "b").length };
  const whiteName = headers.White ?? "Brancas";
  const blackName = headers.Black ?? "Pretas";

  let mode: "summary" | "review" = "summary";
  let cursor = 0;
  let flipped = me !== "" && blackName.toLowerCase() === me;
  let summary: GameSummary | null = null;
  let version = 0;
  let positions: (PositionAnalysis | null)[] = game.fens.map(() => null);
  let book: Book = {};
  let variation: Variation | null = null;
  let retry: Retry | null = null;
  let selected: Square | undefined;
  let live: LiveUpdate | null = null;
  const liveEngine = new LiveEngine(3, 26);
  let checker: EngineWorker | null = null;

  // MARK: Elementos fixos

  const board = new Board({
    onDown(square) {
      const fen = displayFen();
      if (selected && selected !== square && legalTargets(fen, selected).includes(square)) {
        tryMove(selected, square, true);
        return false;
      }
      if (canMove(fen, square)) {
        selected = square;
        renderBoard(false);
        return true;
      }
      if (selected) {
        selected = undefined;
        renderBoard(false);
      }
      return false;
    },
    onDrop(from, to) {
      tryMove(from, to, false);
    },
  });

  const evalFill = h("div", { class: "eval-fill" });
  const evalText = h("span", { class: "eval-text" });
  const evalBar = h("div", { class: "eval-bar" }, evalFill, evalText);
  const topPlayer = h("div", { class: "player" });
  const bottomPlayer = h("div", { class: "player" });

  const graph = new EvalGraph((index) => {
    if (mode === "summary") mode = "review";
    seek(index);
  });

  const panelHead = h("div", { class: "panel-head" });
  const panelBody = h("div", { class: "panel-body" });
  const panelFoot = h("div", { class: "panel-foot" });
  const popover = h("div", { class: "popover", hidden: true });

  const summaryView = h("div", { class: "summary-view" });
  const coachHost = h("div", { class: "coach" });
  const engineHost = h("div", { class: "engine" });
  // Tempo gasto em cada lance, pelos relógios do PGN ("180+2" = 3 min + 2 s por lance).
  const [baseTime, increment] = (headers.TimeControl ?? "").split("+").map(Number);
  const spent: (number | null)[] = game.plies.map((ply, i) => {
    if (!ply.clock || !baseTime || (headers.TimeControl ?? "").includes("/")) return null;
    let before = baseTime;
    for (let k = i - 2; k >= 0; k -= 2) {
      const clock = game.plies[k].clock;
      if (clock) {
        before = clockSeconds(clock);
        break;
      }
    }
    return Math.max(0, before - clockSeconds(ply.clock) + (increment || 0));
  });
  const hasClock = spent.some((x) => x !== null && x > 0);
  const timeChart = new TimeChart((index) => {
    if (mode === "summary") mode = "review";
    seek(index);
  });
  if (hasClock) {
    timeChart.set(
      spent,
      game.plies.map((p) => p.color),
      game.plies.map((p, i) => `${p.moveNumber}${p.color === "w" ? "." : "…"} ${p.san} · ${formatSeconds(spent[i])}`),
    );
  }

  const graphSlot = h("div", { class: "graph-slot" });
  const movesHost = h("div", { class: "moves" });
  const reviewView = h("div", { class: "review-view" }, coachHost, engineHost, graphSlot, movesHost);

  // No celular o treinador fica acima do tabuleiro, como no app do Chess.com.
  const mobileCoach = h("div", { class: "mobile-coach" });
  const narrow = window.matchMedia("(max-width: 960px)");

  app.replaceChildren(
    h(
      "div",
      { class: "review-page" },
      mobileCoach,
      h("div", { class: "board-area" }, evalBar, h("div", { class: "board-stack" }, topPlayer, board.el, bottomPlayer)),
      h("aside", { class: "panel" }, panelHead, popover, panelBody, panelFoot),
    ),
  );

  // MARK: Estado derivado

  /** A posição na tela. */
  function displayFen(): string {
    if (retry) return game.fens[retry.plyIndex];
    if (variation) return variation.shown ? variation.moves[variation.shown - 1].fen : game.fens[variation.base];
    return game.fens[cursor];
  }

  function analyzing() {
    const status = analyzer.status(id)?.status;
    return status === "running" || status === "queued";
  }

  function refresh() {
    const analysis = loadAnalysis(id);
    if (analysis && analysis.positions.length === game.fens.length) positions = analysis.positions;
    summary = summarize(game, positions, book);
    version++;
    update(false);
  }

  // Durante a análise as posições chegam várias por segundo: o resumo é
  // recalculado no máximo a cada 400 ms.
  let refreshTimer = 0;
  let lastRefresh = 0;
  function scheduleRefresh() {
    if (refreshTimer) return;
    const wait = Math.max(0, 400 - (performance.now() - lastRefresh));
    refreshTimer = window.setTimeout(() => {
      refreshTimer = 0;
      lastRefresh = performance.now();
      refresh();
    }, wait);
  }

  // MARK: Navegação

  function seek(index: number, sound = true) {
    const target = Math.max(0, Math.min(n, index));
    const step = target - cursor;
    const leaving = !!(variation || retry);
    variation = null;
    retry = null;
    selected = undefined;
    cursor = target;
    if (sound && !leaving && step === 1) playSound(soundForSan(game.plies[cursor - 1].san));
    else if (sound && step !== 0) playSound("move");
    update(Math.abs(step) <= 1 || leaving);
  }

  function back() {
    if (retry) return;
    if (variation) {
      if (variation.shown > 0) variation.shown--;
      else return seek(variation.base);
      selected = undefined;
      playSound("move");
      return update(true);
    }
    seek(cursor - 1);
  }

  function forward() {
    if (retry) return;
    if (variation) {
      if (variation.shown < variation.moves.length) {
        variation.shown++;
        playSound(soundForSan(variation.moves[variation.shown - 1].san));
      }
      selected = undefined;
      return update(true);
    }
    if (mode === "summary") mode = "review";
    seek(cursor + 1);
  }

  function startReview() {
    mode = "review";
    seek(cursor === 0 ? 1 : cursor);
  }

  // MARK: Lances no tabuleiro

  function legalTargets(fen: string, from: Square): Square[] {
    return new Chess(fen).moves({ square: from, verbose: true }).map((m) => m.to);
  }

  function canMove(fen: string, square: Square): boolean {
    const chess = new Chess(fen);
    const piece = chess.get(square);
    if (!piece || piece.color !== chess.turn()) return false;
    if (retry && (retry.solved || retry.busy)) return false;
    return true;
  }

  function tryMove(from: Square, to: Square, animate: boolean) {
    const chess = new Chess(displayFen());
    let move;
    try {
      move = chess.move({ from, to, promotion: "q" });
    } catch {
      selected = undefined;
      renderBoard(false);
      return;
    }
    selected = undefined;
    playSound(soundForSan(move.san));
    if (mode === "summary") mode = "review";
    if (retry) {
      void checkRetry(move.lan, move.san);
      return;
    }
    if (!variation && game.plies[cursor]?.uci === move.lan) {
      cursor++;
      update(animate);
      return;
    }
    const base = variation ?? { base: cursor, moves: [], shown: 0 };
    const kept = base.moves.slice(0, base.shown);
    kept.push(toVarMove(move));
    variation = { base: base.base, moves: kept, shown: kept.length };
    update(animate);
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

  /** Abre uma variação com os lances de uma linha do motor, a partir da posição `baseIndex` da partida. */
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
    if (variation.shown) playSound(soundForSan(moves[variation.shown - 1].san));
    update(true);
  }

  /** Abre uma linha a partir da posição que está na tela (pode estar numa variação). */
  function openLineHere(pv: string[], upTo: number) {
    if (!variation) return openLine(cursor, pv, upTo);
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
    update(upTo === 1);
  }

  // MARK: Tentar de novo

  function startRetry(plyIndex: number) {
    variation = null;
    selected = undefined;
    const color = game.plies[plyIndex].color === "w" ? "brancas" : "pretas";
    retry = { plyIndex, message: `Encontre um lance melhor para as ${color}.`, tone: "info", solved: false, busy: false };
    update(true);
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
      update(true);
      return;
    }
    retry = { ...retry, busy: true, tone: "info", message: `Conferindo ${san}…` };
    update(true);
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
    update(false);
  }

  // MARK: Motor ao vivo

  let liveFen = "";
  function syncLiveEngine() {
    const fen = displayFen();
    // Enquanto a partida é analisada, o motor ao vivo espera: os dois
    // disputariam os mesmos núcleos.
    const wanted = mode === "review" && prefs.liveEngine && !retry && !analyzing() && !new Chess(fen).isGameOver() ? fen : "";
    if (wanted === liveFen) return;
    liveFen = wanted;
    live = null;
    if (!wanted) {
      liveEngine.stop();
      return;
    }
    // O motor completo só abre depois do download (o mesmo da análise).
    const flavor = prefs.engine;
    void downloadEngine(liveSpec(flavor), () => {}).then(() => {
      if (liveFen !== wanted) return;
      liveEngine.setFlavor(flavor);
      liveEngine.analyze(wanted, (update) => {
        if (update.fen !== liveFen) return;
        live = update;
        scheduleEngine();
      });
    });
  }

  let engineTimer = 0;
  function scheduleEngine() {
    if (engineTimer) return;
    engineTimer = window.setTimeout(() => {
      engineTimer = 0;
      renderEngine();
      if (variation) {
        renderEval();
        renderBoard(false);
      }
    }, 180);
  }

  // MARK: Render

  /** Tudo o que depende da posição. As partes caras se refazem só quando a análise muda. */
  function update(animate: boolean) {
    syncLiveEngine();
    renderBoard(animate);
    renderEval();
    renderPlayers();
    renderPanel();
  }

  function renderBoard(animate: boolean) {
    const fen = displayFen();
    let lastMove: { from: Square; to: Square } | undefined;
    let classification: Classification | undefined;
    const arrows: Arrow[] = [];

    if (retry) {
      const prev = retry.plyIndex > 0 ? game.plies[retry.plyIndex - 1] : undefined;
      lastMove = prev ? { from: prev.from, to: prev.to } : undefined;
      const best = positions[retry.plyIndex]?.lines[0]?.pv[0];
      if (retry.solved && best) arrows.push({ uci: best, kind: "best" });
    } else if (variation) {
      const last = variation.shown ? variation.moves[variation.shown - 1] : undefined;
      const prev = !last && variation.base > 0 ? game.plies[variation.base - 1] : undefined;
      lastMove = last ? { from: last.from, to: last.to } : prev ? { from: prev.from, to: prev.to } : undefined;
      const best = live?.fen === fen ? live.lines[0]?.pv[0] : undefined;
      if (best && prefs.liveEngine) arrows.push({ uci: best, kind: "engine" });
    } else {
      const ply = cursor > 0 ? game.plies[cursor - 1] : undefined;
      const review = ply ? summary?.reviews[cursor - 1] : undefined;
      lastMove = ply ? { from: ply.from, to: ply.to } : undefined;
      if (mode === "review" && review) {
        classification = review.classification;
        if (BAD.includes(review.classification) && review.bestLine?.pv[0]) arrows.push({ uci: review.bestLine.pv[0], kind: "best" });
      }
    }
    board.set({
      fen,
      flipped,
      lastMove,
      classification,
      arrows,
      selected,
      targets: selected ? legalTargets(fen, selected) : undefined,
      animate,
    });
  }

  function currentScore(): { white: number | null; label: string } {
    if (variation || retry) {
      const fen = displayFen();
      const chess = new Chess(fen);
      if (chess.isCheckmate()) return { white: chess.turn() === "w" ? 0 : 1, label: chess.turn() === "w" ? "0-1" : "1-0" };
      if (chess.isDraw()) return { white: 0.5, label: "½" };
      const score = live?.fen === fen ? live.lines[0]?.score : undefined;
      if (!score) return { white: null, label: "" };
      return { white: whiteExpected(score), label: scoreText(score).replace("+", "") };
    }
    const white = summary?.whiteExpected[cursor] ?? null;
    const score = positions[cursor]?.lines[0]?.score;
    if (white === null || !score) return { white, label: "" };
    if ("mate" in score && score.mate === 0) return { white, label: game.fens[cursor].split(" ")[1] === "w" ? "0-1" : "1-0" };
    return { white, label: scoreText(score).replace("+", "").replace("−", "") };
  }

  function renderEval() {
    const { white, label } = currentScore();
    const shown = white ?? 0.5;
    evalFill.style.height = `${shown * 100}%`;
    evalBar.classList.toggle("flipped", flipped);
    evalText.textContent = label;
    evalText.className = `eval-text ${shown >= 0.5 ? "for-white" : "for-black"}`;
  }

  function renderPlayers() {
    const position = variation ? variation.base : retry ? retry.plyIndex : cursor;
    const fen = displayFen();
    const clockAt = (color: "w" | "b") => {
      for (let i = position - 1; i >= 0; i--) if (game.plies[i].color === color) return game.plies[i].clock;
      return undefined;
    };
    // Peças que cada lado já capturou, e a diferença de material.
    const counts: Record<string, number> = {};
    for (const ch of fen.split(" ")[0]) if (/[pnbrqPNBRQ]/.test(ch)) counts[ch] = (counts[ch] ?? 0) + 1;
    const start: Record<string, number> = { p: 8, n: 2, b: 2, r: 2, q: 1 };
    const material = (color: "w" | "b") =>
      Object.keys(VALUE).reduce((sum, p) => sum + (counts[color === "w" ? p.toUpperCase() : p] ?? 0) * VALUE[p], 0);
    const diff = material("w") - material("b");

    const strip = (color: "w" | "b") => {
      const name = color === "w" ? whiteName : blackName;
      const elo = color === "w" ? headers.WhiteElo : headers.BlackElo;
      const clock = clockAt(color);
      const opponent = color === "w" ? "b" : "w";
      const captured: HTMLElement[] = [];
      for (const p of ["p", "n", "b", "r", "q"]) {
        const key = opponent === "w" ? p.toUpperCase() : p;
        const missing = Math.max(0, start[p] - (counts[key] ?? 0));
        if (!missing) continue;
        const group = h("span", { class: `cap-group cap-${p}` });
        for (let k = 0; k < missing; k++) group.append(h("img", { src: pieceUrl(opponent + p.toUpperCase()), alt: "" }));
        captured.push(group);
      }
      const ahead = color === "w" ? diff : -diff;
      const toMove = fen.split(" ")[1] === color;
      return [
        h("div", { class: `avatar ${color === "w" ? "white" : "black"}` }, name.slice(0, 1).toUpperCase()),
        h(
          "div",
          { class: "pinfo" },
          h("div", { class: "pname" }, h("strong", {}, name), elo ? h("span", { class: "elo" }, `(${elo})`) : ""),
          h("div", { class: "captured" }, ...captured, ahead > 0 ? h("span", { class: "plus" }, `+${ahead}`) : ""),
        ),
        clock ? h("div", { class: `clock ${color === "w" ? "white" : "black"} ${toMove ? "running" : ""}` }, clock.replace(/\.\d+$/, "")) : "",
      ];
    };
    topPlayer.replaceChildren(...strip(flipped ? "w" : "b"));
    bottomPlayer.replaceChildren(...strip(flipped ? "b" : "w"));
  }

  // MARK: Painel

  let shownMode: string | null = null;
  function renderPanel() {
    if (shownMode !== mode) {
      shownMode = mode;
      renderHead();
      panelBody.replaceChildren(mode === "summary" ? summaryView : reviewView);
      panelBody.classList.toggle("fixed", mode === "review");
      if (mode === "review") graphSlot.replaceChildren(graph.el);
      builtSummary = -1;
      panelBody.scrollTop = 0;
    }
    const at = variation ? variation.base : retry ? retry.plyIndex : cursor;
    graph.setCursor(at);
    timeChart.setCursor(at);
    if (builtGraph !== version) {
      builtGraph = version;
      graph.setPoints(
        game.fens.map((_, i) => {
          const r = i > 0 ? summary?.reviews[i - 1] : undefined;
          return {
            white: summary?.whiteExpected[i] ?? null,
            icon: r && MARKED.includes(r.classification) ? r.classification : undefined,
          };
        }),
        { phases: phaseStarts(), tooltip: graphTooltip },
      );
    }
    const coachHome = mode === "review" && narrow.matches ? mobileCoach : reviewView;
    if (coachHost.parentElement !== coachHome) coachHome.prepend(coachHost);
    mobileCoach.hidden = coachHome !== mobileCoach;
    if (mode === "summary") renderSummary();
    else {
      renderCoach();
      renderEngine();
      renderMoves();
    }
    renderFoot();
  }
  let builtGraph = -1;

  function phaseStarts(): { index: number; label: string }[] {
    if (!summary?.complete) return [];
    const out: { index: number; label: string }[] = [];
    summary.phaseOf.forEach((phase, i) => {
      if (i === 0 || phase !== summary!.phaseOf[i - 1]) out.push({ index: i, label: PHASE_LABEL[phase] });
    });
    return out;
  }

  function graphTooltip(index: number): string {
    if (index === 0) return "Posição inicial";
    const ply = game.plies[index - 1];
    const r = summary?.reviews[index - 1];
    const score = positions[index]?.lines[0]?.score;
    const parts = [`${ply.moveNumber}${ply.color === "w" ? "." : "…"} ${ply.san}`];
    if (r) parts.push(CLASSIFICATION_INFO[r.classification].label);
    if (score) parts.push(scoreText(score));
    if (spent[index - 1] !== null && hasClock) parts.push(formatSeconds(spent[index - 1]));
    return parts.join(" · ");
  }

  function renderHead() {
    const settingsButton = h("button", { class: "icon-btn", title: "Configurações", "aria-label": "Configurações" }, uiIcon("gear"));
    settingsButton.addEventListener("click", () => {
      popover.hidden = !popover.hidden;
      if (!popover.hidden) renderPopover();
    });
    const soundButton = h("button", { class: "icon-btn", title: "Som dos lances", "aria-label": "Som dos lances" }, uiIcon(prefs.sound ? "sound" : "mute"));
    soundButton.addEventListener("click", () => {
      prefs.sound = !prefs.sound;
      soundButton.replaceChildren(uiIcon(prefs.sound ? "sound" : "mute"));
      if (prefs.sound) playSound("move");
    });
    const title = h("div", { class: "panel-title" }, h("span", { class: "title-icon" }, uiIcon("star", 18)), "Revisão da partida");
    if (mode === "review") {
      const backButton = h("button", { class: "icon-btn", title: "Voltar ao resumo", "aria-label": "Voltar ao resumo" }, uiIcon("back"));
      backButton.addEventListener("click", () => {
        mode = "summary";
        variation = null;
        retry = null;
        update(false);
      });
      title.prepend(backButton);
    }
    panelHead.replaceChildren(title, h("div", { class: "head-actions" }, soundButton, settingsButton));
  }

  function renderPopover() {
    const copy = h("button", { class: "btn secondary", disabled: !summary?.complete }, "Copiar PGN anotado");
    copy.addEventListener("click", async () => {
      await navigator.clipboard.writeText(annotatedPgn());
      copy.textContent = "Copiado!";
      setTimeout(() => (copy.textContent = "Copiar PGN anotado"), 1500);
    });
    const download = h("button", { class: "btn secondary", disabled: !summary?.complete }, uiIcon("download", 16), "Baixar PGN");
    download.addEventListener("click", () => {
      const blob = new Blob([annotatedPgn()], { type: "application/x-chess-pgn" });
      const link = h("a", { href: URL.createObjectURL(blob), download: `${whiteName}-x-${blackName}.pgn` });
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    });
    const flip = h("button", { class: "btn secondary" }, uiIcon("flip", 16), "Virar tabuleiro (F)");
    flip.addEventListener("click", flipBoard);
    const close = h("button", { class: "icon-btn close", "aria-label": "Fechar" }, "✕");
    close.addEventListener("click", () => (popover.hidden = true));
    popover.replaceChildren(
      h("div", { class: "pop-head" }, h("strong", {}, "Configurações"), close),
      h("p", { class: "pop-label" }, "Motor e profundidade"),
      engineSettings(() => {
        analyzer.enqueue(id, true);
        liveFen = "";
        refresh();
      }),
      h("p", { class: "pop-label" }, "Partida"),
      h("div", { class: "pop-actions" }, copy, download, flip),
      stored!.url ? h("a", { class: "pop-link", href: stored!.url, target: "_blank", rel: "noopener" }, "Abrir a partida no Chess.com ↗") : "",
    );
  }

  function flipBoard() {
    flipped = !flipped;
    update(false);
  }

  function coachAvatar() {
    return h("div", { class: "coach-avatar" }, h("img", { src: pieceUrl("wN"), alt: "" }));
  }

  // MARK: Resumo

  let builtSummary = -1;
  let builtProgress = "";
  function renderSummary() {
    const progressKey = JSON.stringify(analyzer.status(id) ?? null);
    if (builtSummary === version && builtProgress === progressKey) return;
    builtSummary = version;
    builtProgress = progressKey;
    const s = summary;
    const complete = !!s?.complete;

    const bubble = h("div", { class: "bubble" }, ...summaryText());
    const progress = progressBlock();

    const counts = (color: "w" | "b") => {
      const result: Partial<Record<Classification, number>> = {};
      game.plies.forEach((ply, i) => {
        const r = s?.reviews[i];
        if (ply.color === color && r) result[r.classification] = (result[r.classification] ?? 0) + 1;
      });
      return result;
    };
    const w = counts("w");
    const b = counts("b");
    const rows: (HTMLElement | string)[] = [];
    rows.push(
      h(
        "div",
        { class: "srow players-row" },
        h("span", {}),
        h("div", { class: "who" }, h("div", { class: "avatar white" }, whiteName.slice(0, 1).toUpperCase()), h("span", {}, whiteName)),
        h("span", {}),
        h("div", { class: "who" }, h("div", { class: "avatar black" }, blackName.slice(0, 1).toUpperCase()), h("span", {}, blackName)),
      ),
      h(
        "div",
        { class: "srow big-row" },
        h("span", { class: "slabel" }, "Precisão"),
        h("div", { class: "score-box white" }, complete && played.w ? fmt(s!.accuracy.white) : "–"),
        h("span", {}),
        h("div", { class: "score-box black" }, complete && played.b ? fmt(s!.accuracy.black) : "–"),
      ),
      h("div", { class: "sdivider" }),
    );
    for (const c of CLASSIFICATIONS) {
      if (c === "forced" && !w[c] && !b[c]) continue;
      const info = CLASSIFICATION_INFO[c];
      rows.push(
        h(
          "div",
          { class: "srow class-row" },
          h("span", { class: "slabel" }, info.label),
          h("span", { class: "count", style: w[c] ? `color:${info.color}` : "" }, String(w[c] ?? 0)),
          h("span", { class: "cicon" }, classIcon(c, 22)),
          h("span", { class: "count", style: b[c] ? `color:${info.color}` : "" }, String(b[c] ?? 0)),
        ),
      );
    }
    rows.push(
      h("div", { class: "sdivider" }),
      h(
        "div",
        { class: "srow big-row" },
        h("span", { class: "slabel", title: RATING_NOTE }, "Rating na partida*"),
        h("div", { class: "score-box white" }, s?.rating.white ? String(s.rating.white) : "–"),
        h("span", {}),
        h("div", { class: "score-box black" }, s?.rating.black ? String(s.rating.black) : "–"),
      ),
      headers.WhiteElo || headers.BlackElo
        ? h(
            "div",
            { class: "srow real-row" },
            h("span", { class: "slabel muted" }, "Rating real"),
            h("span", { class: "real" }, headers.WhiteElo ?? "–"),
            h("span", {}),
            h("span", { class: "real" }, headers.BlackElo ?? "–"),
          )
        : "",
    );
    for (const phase of [0, 1, 2] as const) {
      const cell = (color: "w" | "b") => {
        const rating = complete ? s!.phaseRatings[color][phase] : null;
        return h("span", { class: "phase-cell", title: rating ? `${fmt(rating.accuracy)}% de precisão` : "" }, rating ? classIcon(rating.classification, 24) : "");
      };
      rows.push(h("div", { class: "srow phase-row" }, h("span", { class: "slabel" }, PHASE_LABEL[phase]), cell("w"), h("span", {}), cell("b")));
    }

    const opening = s?.openingName ?? openingFromHeaders(headers);
    summaryView.replaceChildren(
      h("div", { class: "coach" }, coachAvatar(), bubble),
      progress ?? "",
      h(
        "div",
        { class: "timeline" },
        h("div", { class: "timeline-head" }, h("span", {}, "Linha do tempo"), h("span", { class: "muted small" }, "passe o mouse ou toque para ver o lance")),
        graph.el,
        hasClock ? h("div", { class: "timeline-sub" }, h("span", {}, "Tempo por lance"), h("span", { class: "legend" }, h("i", { class: "w" }), whiteName, h("i", { class: "b" }), blackName)) : "",
        hasClock ? timeChart.el : "",
      ),
      h("div", { class: "summary-table" }, ...rows),
      h(
        "p",
        { class: "game-meta" },
        [opening, headers.Result, formatDate(headers.Date)].filter(Boolean).join(" · "),
        h("br"),
        `${ENGINES[prefs.engine].label} · profundidade ${prefs.depth} · `,
        linkButton("alterar", () => {
          popover.hidden = false;
          renderPopover();
        }),
      ),
    );
  }

  function linkButton(label: string, action: () => void) {
    const button = h("button", { class: "link" }, label);
    button.addEventListener("click", action);
    return button;
  }

  function summaryText(): (Node | string)[] {
    const s = summary;
    if (!s?.complete) {
      const status = analyzer.status(id);
      if (status?.status === "error") return [h("p", {}, "Não consegui analisar a partida. ", status.error ?? "")];
      return [h("p", {}, "Estou analisando a partida, lance por lance. A tabela vai se completando enquanto isso.")];
    }
    const result = headers.Result;
    const out: (Node | string)[] = [];
    const winner = result === "1-0" ? whiteName : result === "0-1" ? blackName : null;
    out.push(h("p", { class: "bubble-title" }, winner ? `${winner} venceu.` : result === "1/2-1/2" ? "Empate." : "Partida analisada."));
    const parts: string[] = [];
    if (played.w && played.b) parts.push(`${whiteName} jogou com ${fmt(s.accuracy.white)}% de precisão e ${blackName} com ${fmt(s.accuracy.black)}%.`);
    else if (played.w || played.b) parts.push(`A partida terminou cedo: ${played.w ? blackName : whiteName} não chegou a jogar.`);
    // O lance que mais custou na partida.
    let worst = -1;
    s.reviews.forEach((r, i) => {
      if (r && BAD.includes(r.classification) && (worst < 0 || r.loss > s.reviews[worst]!.loss)) worst = i;
    });
    if (worst >= 0 && s.reviews[worst]!.loss >= 0.1) {
      const ply = game.plies[worst];
      const info = CLASSIFICATION_INFO[s.reviews[worst]!.classification];
      parts.push(`O lance que mais pesou foi ${ply.moveNumber}${ply.color === "w" ? "." : "…"} ${ply.san} (${info.label.toLowerCase()}).`);
    }
    out.push(h("p", {}, parts.join(" ")));
    return out;
  }

  function progressBlock(): HTMLElement | null {
    const progress = analyzer.status(id);
    const active = progress && progress.status !== "done";
    if (summary?.complete && !active) return null;
    if (progress?.status === "error") return h("p", { class: "error small" }, progress.error ?? "Falha na análise.");
    const { percent, label } = progressInfo();
    return h(
      "div",
      { class: "progress-block" },
      h("div", { class: "progress" }, h("div", { class: "progress-fill", style: `width:${percent}%` })),
      h("p", { class: "small muted" }, label),
    );
  }

  function progressInfo(): { percent: number; label: string; short: string } {
    const progress = analyzer.status(id);
    const done = summary && !summary.complete ? summary.whiteExpected.filter((v) => v !== null).length : 0;
    const total = game.fens.length;
    let percent = Math.floor((done / total) * 100);
    let label: string;
    let short: string;
    if (progress?.verifying) {
      const v = progress.verifying;
      percent = v.total ? Math.floor((v.done / v.total) * 100) : 100;
      label = `Conferindo mais a fundo os lances decisivos: ${v.done} de ${v.total} posições`;
      short = `Conferindo lances decisivos… ${percent}%`;
    } else if (progress?.download) {
      const mb = (bytes: number) => (bytes / 1048576).toFixed(0);
      const { loaded, total: size } = progress.download;
      const expected = size || ENGINES[prefs.engine].megabytes * 1048576;
      percent = Math.min(100, Math.floor((loaded / expected) * 100));
      label = `Baixando o motor: ${mb(loaded)} de ~${mb(expected)} MB (só na primeira vez)`;
      short = `Baixando o motor… ${percent}%`;
    } else if (progress?.starting) {
      label = "Preparando o motor…";
      short = label;
    } else if (progress?.status === "queued") {
      label = "Na fila, esperando outra partida terminar…";
      short = "Na fila…";
    } else {
      label = `Analisando: ${done} de ${total} posições · ${analyzer.description}`;
      short = `Analisando a partida… ${percent}%`;
    }
    return { percent, label, short };
  }

  // MARK: Revisão lance a lance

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
    if (retry) {
      const r = retry;
      const ply = game.plies[r.plyIndex];
      coachHost.replaceChildren(
        coachAvatar(),
        h(
          "div",
          { class: `bubble tone-${r.tone}` },
          h("p", { class: "bubble-title" }, `Tentar de novo: ${ply.moveNumber}${ply.color === "w" ? "." : "…"}`),
          h("p", {}, r.message),
          h("p", { class: "muted small" }, `Na partida foi jogado ${ply.san}. Mova uma peça no tabuleiro.`),
        ),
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
          update(true);
        });
        return button;
      });
      coachHost.replaceChildren(
        coachAvatar(),
        h(
          "div",
          { class: "bubble" },
          h("p", { class: "bubble-title" }, "Variação"),
          h("p", { class: "small muted" }, `Explorando ${baseLabel}. Jogue lances no tabuleiro; o motor avalia cada um.`),
          moves.length ? h("p", { class: "pv" }, ...moves) : "",
        ),
      );
      return;
    }

    if (cursor === 0) {
      coachHost.replaceChildren(
        coachAvatar(),
        h("div", { class: "bubble" }, h("p", {}, "Posição inicial. Avance com ▶ ou com as setas do teclado; os momentos-chave ficam marcados no gráfico.")),
      );
      return;
    }

    const ply = game.plies[cursor - 1];
    const review = summary?.reviews[cursor - 1];
    const before = positions[cursor - 1];
    const after = positions[cursor];
    if (!review || !before || !after) {
      coachHost.replaceChildren(coachAvatar(), h("div", { class: "bubble" }, h("p", {}, h("strong", {}, ply.san), h("span", { class: "muted" }, " — aguardando o motor…"))));
      return;
    }
    const info = CLASSIFICATION_INFO[review.classification];
    const opening = book[bookKey(ply.fenAfter)]?.[1];
    const sentences = explainMove(ply, review, before, after, summary!.whiteExpected[cursor] ?? 0.5, opening);
    const evalScore = scoreText(review.scoreAfter);
    const whiteAhead = (summary!.whiteExpected[cursor] ?? 0.5) >= 0.5;
    const children: (Node | string)[] = [
      h(
        "div",
        { class: "bubble-head" },
        classIcon(review.classification, 24),
        h("span", { class: "verdict", style: `color:${info.color}` }, h("strong", {}, ply.san), ` ${info.phrase}`),
        h("span", { class: `eval-chip ${whiteAhead ? "white" : "black"}` }, evalScore),
      ),
      ...sentences.map((text) => h("p", {}, text)),
    ];
    if (review.bestLine?.pv.length && !["book", "forced", "best", "great", "brilliant"].includes(review.classification) && !ply.san.endsWith("#")) {
      const bestSan = sanOf(ply.fenBefore, review.bestLine.pv[0]);
      const bestClass: Classification = "best";
      children.push(
        h(
          "div",
          { class: "best-line" },
          h(
            "div",
            { class: "best-head" },
            classIcon(bestClass, 18),
            h("span", {}, h("strong", {}, bestSan), " era o melhor"),
            review.bestScore ? h("span", { class: "muted" }, ` (${scoreText(review.bestScore)})`) : "",
          ),
          lineButtons(ply.fenBefore, review.bestLine.pv, (upTo) => openLine(cursor - 1, review.bestLine!.pv, upTo), 8),
        ),
      );
    }
    if (cursor === n && summary?.complete) children.push(finalBlock());
    coachHost.replaceChildren(coachAvatar(), h("div", { class: "bubble" }, ...children));
  }

  /** No último lance: como cada um jogou, em rating estimado. */
  function finalBlock(): HTMLElement {
    const s = summary!;
    const line = (color: "w" | "b") => {
      const name = color === "w" ? whiteName : blackName;
      const estimate = color === "w" ? s.rating.white : s.rating.black;
      const real = Number(color === "w" ? headers.WhiteElo : headers.BlackElo) || null;
      const accuracy = color === "w" ? s.accuracy.white : s.accuracy.black;
      if (!played[color]) return h("p", {}, h("strong", {}, name), " não chegou a jogar.");
      let compare = "";
      if (estimate && real) {
        const diff = estimate - real;
        compare = Math.abs(diff) < 100 ? ", no nível do próprio rating" : diff > 0 ? `, ${diff} acima do rating (${real})` : `, ${-diff} abaixo do rating (${real})`;
      }
      return h(
        "p",
        { class: "final-line" },
        h("span", { class: `avatar ${color === "w" ? "white" : "black"}` }, name.slice(0, 1).toUpperCase()),
        h("span", {}, h("strong", {}, name), estimate ? ` jogou como ~${estimate}${compare}.` : ".", h("span", { class: "muted" }, ` Precisão ${fmt(accuracy)}%.`)),
      );
    };
    return h("div", { class: "final-block" }, h("p", { class: "bubble-title" }, "Fim de partida"), line("w"), line("b"), h("p", { class: "muted small" }, RATING_NOTE));
  }

  function renderEngine() {
    const toggle = h("input", { type: "checkbox", checked: prefs.liveEngine, "aria-label": "Ligar motor" });
    toggle.addEventListener("change", () => {
      prefs.liveEngine = toggle.checked;
      update(false);
    });
    const fen = displayFen();
    const over = new Chess(fen).isGameOver();
    const status = retry
      ? "pausado durante o desafio"
      : !prefs.liveEngine
        ? "desligado"
        : analyzing()
          ? "volta quando a análise terminar"
          : over
            ? "fim de partida"
            : live?.fen === fen
              ? `${ENGINES[prefs.engine].label} · prof. ${live.depth}`
              : "calculando…";
    const head = h("div", { class: "engine-head" }, h("label", { class: "switch" }, toggle, h("span", { class: "slider" }), h("span", {}, "Motor")), h("span", { class: "muted small" }, status));
    const active = prefs.liveEngine && !retry && !analyzing() && !over;
    const lines = active && live?.fen === fen ? live.lines : [];
    // Três linhas reservadas desde o início: a lista de lances não pula quando elas chegam.
    const placeholders = active ? Math.max(0, 3 - lines.length) : 0;
    engineHost.replaceChildren(
      head,
      ...lines.map((line) =>
        h(
          "div",
          { class: "engine-line" },
          h("span", { class: `eval-chip ${whiteExpected(line.score) >= 0.5 ? "white" : "black"}` }, scoreText(line.score)),
          lineButtons(fen, line.pv, (upTo) => openLineHere(line.pv, upTo), 8),
        ),
      ),
      ...Array.from({ length: placeholders }, () => h("div", { class: "engine-line placeholder" }, h("span", { class: "eval-chip black" }, "…"))),
    );
  }

  let builtMoves = -1;
  let moveCells: HTMLElement[] = [];
  function renderMoves() {
    if (builtMoves !== version) {
      builtMoves = version;
      moveCells = [];
      const rows: HTMLElement[] = [];
      for (let i = 0; i < n; i++) {
        const ply = game.plies[i];
        const review = summary?.reviews[i];
        const showIcon = review && !QUIET.includes(review.classification);
        const cell = h("button", { class: "move" }, showIcon && review ? classIcon(review.classification, 16) : "", h("span", {}, ply.san));
        if (review && !QUIET.includes(review.classification)) cell.style.color = CLASSIFICATION_INFO[review.classification].color;
        cell.addEventListener("click", () => {
          seek(i + 1);
        });
        moveCells[i] = cell;
        if (ply.color === "b" && rows.length && i > 0) {
          rows[rows.length - 1].append(cell);
          continue;
        }
        const row = h("div", { class: `move-row ${rows.length % 2 ? "odd" : ""}` }, h("span", { class: "num" }, `${ply.moveNumber}.`));
        if (ply.color === "b") row.append(h("span", { class: "move empty" }, "…"));
        row.append(cell);
        rows.push(row);
      }
      movesHost.replaceChildren(...rows);
    }
    const active = !variation && !retry ? cursor - 1 : variation ? variation.base - 1 : retry!.plyIndex - 1;
    movesHost.querySelector(".move.current")?.classList.remove("current");
    const cell = moveCells[active];
    if (cell) {
      cell.classList.add("current");
      // Rola só a lista de lances, nunca a página.
      const box = movesHost;
      if (box.scrollWidth > box.clientWidth + 4) {
        // Celular: a lista vira uma faixa horizontal.
        const left = cell.offsetLeft;
        box.scrollLeft = Math.max(0, left - box.clientWidth / 2 + cell.offsetWidth / 2);
        return;
      }
      const top = cell.offsetTop;
      if (top < box.scrollTop + 8) box.scrollTop = Math.max(0, top - 30);
      else if (top + cell.offsetHeight > box.scrollTop + box.clientHeight - 8) box.scrollTop = top - box.clientHeight + cell.offsetHeight + 30;
    }
  }

  function renderFoot() {
    const navButton = (icon: string, title: string, action: () => void, disabled = false) => {
      const button = h("button", { class: "nav-btn", title, "aria-label": title, disabled }, uiIcon(icon, 22));
      button.addEventListener("click", action);
      return button;
    };
    const nav = h(
      "div",
      { class: "nav-row" },
      navButton("flip", "Virar tabuleiro (F)", flipBoard),
      navButton("first", "Início", () => seek(0)),
      navButton("prev", "Lance anterior (←)", back),
      navButton("next", "Próximo lance (→)", forward),
      navButton("last", "Fim", () => seek(n)),
    );

    if (mode === "summary") {
      // Como no Chess.com: primeiro a partida inteira é analisada, depois a revisão.
      const ready = !!summary?.complete && !analyzing();
      const failed = analyzer.status(id)?.status === "error";
      const start = h(
        "button",
        { class: `btn primary big ${ready ? "" : "waiting"}`, disabled: !ready && !failed },
        ...(ready ? [uiIcon("star", 20), "Começar revisão"] : failed ? ["Tentar analisar de novo"] : [h("span", { class: "spinner" }), progressInfo().short]),
      );
      if (!ready && !failed) start.style.setProperty("--p", `${progressInfo().percent}%`);
      start.addEventListener("click", () => {
        if (failed && !ready) {
          analyzer.enqueue(id, true);
          return;
        }
        startReview();
      });
      panelFoot.replaceChildren(start, nav);
      return;
    }

    const actions: HTMLElement[] = [];
    const action = (label: string, icon: string, handler: () => void, cls = "secondary", short = label) => {
      const button = h("button", { class: `btn ${cls}`, title: label }, uiIcon(icon, 18), h("span", { class: "lbl-long" }, label), h("span", { class: "lbl-short" }, short));
      button.addEventListener("click", handler);
      actions.push(button);
    };
    if (retry) {
      const r = retry;
      action(r.solved ? "Ver a linha" : "Mostrar solução", "bulb", () => {
        const best = positions[r.plyIndex]?.lines[0];
        if (best) openLine(r.plyIndex, best.pv, 1);
      });
      action("Voltar à partida", "back", () => seek(r.plyIndex + 1, false), "primary");
    } else if (variation) {
      const base = variation.base;
      action("Voltar à partida", "back", () => seek(base, false), "primary");
    } else {
      const review = cursor > 0 ? summary?.reviews[cursor - 1] : undefined;
      if (review?.bestLine?.pv.length && !["best", "book", "forced", "great", "brilliant"].includes(review.classification) && !game.plies[cursor - 1].san.endsWith("#")) {
        action("Melhor", "star", () => openLine(cursor - 1, review.bestLine!.pv, 1));
      }
      if (review && BAD.includes(review.classification)) action("Tentar de novo", "retry", () => startRetry(cursor - 1), "secondary", "De novo");
      const moments = keyMoments();
      const next = moments.find((m) => m > cursor);
      if (next !== undefined) action("Momento-chave", "key", () => seek(next), "secondary", "Chave");
      if (cursor < n) action("Próximo", "next", forward, "primary");
    }
    panelFoot.replaceChildren(h("div", { class: "action-row" }, ...actions), nav);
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
    const target = event.target;
    if (target instanceof Element && target.closest("input, textarea, select")) return;
    if (event.key === "ArrowLeft") back();
    else if (event.key === "ArrowRight") forward();
    else if (event.key === "Home") seek(0);
    else if (event.key === "End") seek(n);
    else if (event.key === "Escape" && !popover.hidden) popover.hidden = true;
    else if (event.key === "Escape" && (variation || retry)) seek(variation ? variation.base : retry!.plyIndex + 1, false);
    else if (event.key === "f" || event.key === "F") flipBoard();
    else return;
    event.preventDefault();
  };
  window.addEventListener("keydown", onKey);

  const onNarrow = () => update(false);
  narrow.addEventListener("change", onNarrow);

  const onProgress = (event: Event) => {
    if ((event as CustomEvent).detail !== id) return;
    scheduleRefresh();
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
    narrow.removeEventListener("change", onNarrow);
    analyzer.removeEventListener("progress", onProgress);
    clearTimeout(refreshTimer);
    clearTimeout(engineTimer);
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

function formatSeconds(seconds: number | null): string {
  if (seconds === null) return "";
  if (seconds < 10) return `${seconds.toFixed(1).replace(".", ",")} s`;
  if (seconds < 60) return `${Math.round(seconds)} s`;
  return `${Math.floor(seconds / 60)} min ${String(Math.round(seconds % 60)).padStart(2, "0")} s`;
}

function formatDate(date?: string): string {
  if (!date || date.includes("?")) return "";
  const [y, m, d] = date.split(".");
  return `${d}/${m}/${y}`;
}
