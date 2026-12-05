import "./style.css";
import {
  archiveLabel,
  ChessComError,
  endingText,
  fetchArchives,
  fetchMonth,
  gameId,
  isAnalyzable,
  outcomeFor,
  sideOf,
  TIME_CLASS_LABEL,
  type ChessComGame,
} from "./chesscom";
import { analyzer } from "./analyzer";
import { loadSummary, prefs, recentGames, saveGame } from "./store";
import { showReview } from "./review";
import { parseGame } from "./analysis";
import { h, $ } from "./dom";
import { engineSettings } from "./settings";

const app = $("#app");

// MARK: - Rotas
//   #/                 início
//   #/u/<usuário>      partidas do usuário no Chess.com
//   #/g/<id>           revisão de uma partida

let teardown: (() => void) | null = null;

function route() {
  teardown?.();
  teardown = null;
  const hash = decodeURIComponent(location.hash.slice(1));
  const [, kind, value] = hash.split("/");
  if (kind === "u" && value) teardown = showUser(value);
  else if (kind === "g" && value) teardown = showReview(app, value);
  else teardown = showHome();
  window.scrollTo(0, 0);
}

window.addEventListener("hashchange", route);

export function go(path: string) {
  location.hash = path;
}

// MARK: - Início

function usernameForm(initial = "") {
  const input = h("input", {
    type: "text",
    name: "username",
    placeholder: "seu usuário no Chess.com",
    autocomplete: "username",
    autocapitalize: "off",
    spellcheck: false,
    value: initial,
    required: true,
  });
  const form = h("form", { class: "search" }, input, h("button", { type: "submit", class: "primary" }, "Ver partidas"));
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const name = input.value.trim();
    if (!name) return;
    prefs.username = name;
    go(`/u/${encodeURIComponent(name.toLowerCase())}`);
  });
  return form;
}

function showHome() {
  const recent = recentGames().slice(0, 8);
  const pgnArea = h("textarea", { placeholder: "Cole aqui o PGN de qualquer partida", rows: 5 });
  const pgnButton = h("button", { class: "secondary" }, "Analisar PGN");
  const pgnError = h("p", { class: "error", hidden: true });
  pgnButton.addEventListener("click", () => {
    const pgn = pgnArea.value.trim();
    if (!pgn) return;
    try {
      const parsed = parseGame(pgn);
      if (parsed.plies.length === 0) throw new Error("sem lances");
      const id = `pgn-${hash(pgn)}`;
      const white = parsed.headers.White ?? "Brancas";
      const black = parsed.headers.Black ?? "Pretas";
      saveGame({ id, pgn, title: `${white} × ${black}`, savedAt: Date.now() });
      go(`/g/${id}`);
    } catch {
      pgnError.textContent = "Não consegui ler esse PGN. Confira se ele está completo.";
      pgnError.hidden = false;
    }
  });

  app.replaceChildren(h("div", { class: "home" },
    h(
      "section",
      { class: "hero" },
      h("h1", {}, "Revise suas partidas do Chess.com, de graça."),
      h(
        "p",
        { class: "lead" },
        "Digite seu usuário, escolha as partidas e o Stockfish analisa tudo aqui mesmo, no seu navegador. ",
        "Sem conta, sem servidor, sem limite.",
      ),
      usernameForm(prefs.username),
    ),
    recent.length
      ? h(
          "section",
          { class: "card" },
          h("h2", {}, "Analisadas neste navegador"),
          h(
            "ul",
            { class: "recent" },
            ...recent.map((g) => {
              const summary = loadSummary(g.id);
              return h(
                "li",
                {},
                h("a", { href: `#/g/${g.id}` }, g.title),
                summary
                  ? h("span", { class: "muted" }, ` ${summary.white.toFixed(1)} × ${summary.black.toFixed(1)}`)
                  : "",
              );
            }),
          ),
        )
      : "",
    h(
      "section",
      { class: "card" },
      h("h2", {}, "Ou cole um PGN"),
      h("p", { class: "muted" }, "Funciona com partidas de qualquer lugar: Lichess, torneios, livros."),
      pgnArea,
      pgnError,
      h("div", { class: "actions" }, pgnButton),
    ),
  ));
  return null;
}

function hash(text: string): string {
  let h1 = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h1 ^= text.charCodeAt(i);
    h1 = Math.imul(h1, 0x01000193);
  }
  return (h1 >>> 0).toString(36);
}

// MARK: - Partidas do usuário

function showUser(username: string) {
  prefs.username = username;
  let archives: string[] = [];
  let loadedMonths = 0;
  const games: ChessComGame[] = [];
  const selected = new Set<string>();
  let filter = "all";
  let disposed = false;

  const status = h("p", { class: "muted" }, "Buscando partidas…");
  const list = h("div", { class: "games" });
  const more = h("button", { class: "secondary", hidden: true }, "Carregar mês anterior");
  const analyzeButton = h("button", { class: "primary", disabled: true }, "Analisar selecionadas");
  const filters = h("div", { class: "chips" });

  function renderFilters() {
    const classes = ["all", ...new Set(games.map((g) => g.time_class))];
    filters.replaceChildren(
      ...classes.map((c) => {
        const chip = h("button", { class: `chip ${c === filter ? "active" : ""}` }, c === "all" ? "Todas" : TIME_CLASS_LABEL[c] ?? c);
        chip.addEventListener("click", () => {
          filter = c;
          renderFilters();
          renderList();
        });
        return chip;
      }),
    );
  }

  function renderList() {
    const visible = games.filter((g) => filter === "all" || g.time_class === filter);
    list.replaceChildren(...visible.map(gameRow));
    analyzeButton.disabled = selected.size === 0;
    analyzeButton.textContent = selected.size ? `Analisar selecionadas (${selected.size})` : "Analisar selecionadas";
  }

  function gameRow(game: ChessComGame) {
    const id = gameId(game);
    const me = sideOf(game, username);
    const outcome = outcomeFor(game, username);
    const date = new Date(game.end_time * 1000);
    const summary = loadSummary(id);
    const progress = analyzer.status(id);
    const ok = isAnalyzable(game);

    const checkbox = h("input", { type: "checkbox", checked: selected.has(id), disabled: !ok, "aria-label": "Selecionar partida" });
    checkbox.addEventListener("change", () => {
      if (checkbox.checked) selected.add(id);
      else selected.delete(id);
      renderList();
    });

    let state: Node | string = "";
    if (progress?.status === "running" && progress.download) {
      const { loaded } = progress.download;
      state = h("span", { class: "tag running" }, `baixando ${Math.round(loaded / 1048576)} MB`);
    } else if (progress?.status === "running" && progress.starting) {
      state = h("span", { class: "tag running" }, "preparando");
    } else if (progress?.status === "running" && progress.verifying) {
      state = h("span", { class: "tag running" }, `conferindo ${pct(progress.verifying)}%`);
    } else if (progress?.status === "running") state = h("span", { class: "tag running" }, `analisando ${pct(progress)}%`);
    else if (progress?.status === "error") state = h("span", { class: "tag error" }, "falhou");
    else if (progress?.status === "queued") state = h("span", { class: "tag" }, "na fila");
    else if (summary) {
      state = h(
        "div",
        { class: "accs", title: "Precisão (Lance a Lance)" },
        h("span", { class: me === "white" ? "mine" : "" }, fmt(summary.white)),
        h("span", { class: me === "black" ? "mine" : "" }, fmt(summary.black)),
      );
    } else if (game.accuracies) {
      state = h(
        "div",
        { class: "accs muted", title: "Precisão calculada pelo Chess.com" },
        h("span", {}, fmt(game.accuracies.white)),
        h("span", {}, fmt(game.accuracies.black)),
      );
    }

    const player = (side: "white" | "black") => {
      const p = game[side];
      return h(
        "div",
        { class: `pl ${side === me ? "me" : ""}` },
        h("span", { class: `sq ${side}` }),
        h("span", { class: "pl-name" }, p.username),
        h("span", { class: "pl-elo" }, `(${p.rating})`),
      );
    };
    const review = h("button", { class: "btn secondary review-btn", disabled: !ok }, summary ? "Ver revisão" : "Revisar");
    review.addEventListener("click", (event) => {
      event.stopPropagation();
      open(game);
    });

    const row = h(
      "div",
      { class: `game ${ok ? "" : "disabled"} ${selected.has(id) ? "picked" : ""}` },
      h("label", { class: "check" }, checkbox),
      h("div", { class: "tc", title: TIME_CLASS_LABEL[game.time_class] ?? game.time_class }, TIME_CLASS_LABEL[game.time_class] ?? game.time_class, game.rules !== "chess" ? h("small", {}, game.rules) : ""),
      h("div", { class: "players" }, player("white"), player("black")),
      h(
        "div",
        { class: `result ${outcome}`, title: endingText(game) },
        h("span", { class: "score" }, whiteScore(game)),
        h("span", { class: "score" }, blackScore(game)),
      ),
      h("div", { class: "state" }, state),
      h("div", { class: "date" }, date.toLocaleDateString("pt-BR", { day: "2-digit", month: "short" }), h("small", {}, endingText(game))),
      h("div", { class: "go" }, review),
    );
    if (ok) {
      row.addEventListener("click", (event) => {
        if ((event.target as HTMLElement).closest("label")) return;
        open(game);
      });
    }
    return row;
  }

  function store(game: ChessComGame) {
    const id = gameId(game);
    saveGame({
      id,
      pgn: game.pgn!,
      title: `${game.white.username} × ${game.black.username}`,
      url: game.url,
      savedAt: Date.now(),
    });
    return id;
  }

  function open(game: ChessComGame) {
    go(`/g/${store(game)}`);
  }

  analyzeButton.addEventListener("click", () => {
    for (const game of games) {
      const id = gameId(game);
      if (!selected.has(id)) continue;
      store(game);
      analyzer.enqueue(id);
    }
    selected.clear();
    renderList();
  });

  async function loadNextMonth() {
    if (loadedMonths >= archives.length) return;
    more.disabled = true;
    const url = archives[loadedMonths];
    status.textContent = `Buscando ${archiveLabel(url)}…`;
    try {
      const month = await fetchMonth(url);
      if (disposed) return;
      games.push(...month);
      loadedMonths++;
      status.textContent = `${games.length} partidas, até ${archiveLabel(url)}.`;
    } catch (error) {
      status.textContent = error instanceof ChessComError ? error.message : "Falha ao buscar as partidas.";
    }
    more.disabled = false;
    more.hidden = loadedMonths >= archives.length;
    renderFilters();
    renderList();
  }

  (async () => {
    try {
      archives = await fetchArchives(username);
      if (disposed) return;
      if (archives.length === 0) {
        status.textContent = "Esse usuário ainda não tem partidas.";
        return;
      }
      await loadNextMonth();
      // Mês recém-começado costuma ter poucas partidas: traz mais um.
      if (games.length < 15 && !disposed) await loadNextMonth();
    } catch (error) {
      status.textContent = error instanceof ChessComError ? error.message : "Falha ao buscar as partidas.";
    }
  })();

  more.addEventListener("click", () => void loadNextMonth());

  let frame = 0;
  const onProgress = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(renderList);
  };
  analyzer.addEventListener("progress", onProgress);

  const search = usernameForm(username);
  app.replaceChildren(h("div", { class: "list-page" },
    h("section", { class: "toolbar" }, search),
    h(
      "section",
      { class: "card" },
      h("div", { class: "list-head" }, h("h2", {}, h("span", { class: "avatar" }, username.slice(0, 1).toUpperCase()), username), status),
      h("div", { class: "list-tools" }, filters, analyzeButton),
      h("details", { class: "engine-box" }, h("summary", {}, "Motor e profundidade da análise"), engineSettings(() => renderList())),
      h(
        "div",
        { class: "games-head" },
        h("span", {}),
        h("span", {}, "Tipo"),
        h("span", {}, "Jogadores"),
        h("span", {}, "Resultado"),
        h("span", {}, "Precisão"),
        h("span", {}, "Data"),
        h("span", {}),
      ),
      list,
      h("div", { class: "actions" }, more),
      h("p", { class: "muted small" }, "Clique numa partida para abrir a revisão, ou marque várias e analise de uma vez. Variantes (960, bughouse…) ficam de fora."),
    ),
  ));

  return () => {
    disposed = true;
    analyzer.removeEventListener("progress", onProgress);
  };
}

function whiteScore(game: ChessComGame) {
  return game.white.result === "win" ? "1" : game.black.result === "win" ? "0" : "½";
}

function blackScore(game: ChessComGame) {
  return game.black.result === "win" ? "1" : game.white.result === "win" ? "0" : "½";
}

const fmt = (value: number) => value.toFixed(1).replace(".", ",");

function pct(p: { done: number; total: number }) {
  return p.total ? Math.floor((p.done / p.total) * 100) : 0;
}

// MARK: - Cabeçalho

$("#brand").addEventListener("click", (event) => {
  event.preventDefault();
  go("/");
});

route();

// Service worker: isolamento de origem (Stockfish multithread) e cache do motor.
// Na primeira visita a página ainda não está isolada; recarrega uma vez, já
// com o service worker no controle.
if ("serviceWorker" in navigator && import.meta.env.PROD) {
  navigator.serviceWorker.register("./sw.js").then(async () => {
    await navigator.serviceWorker.ready;
    if (!window.crossOriginIsolated && !sessionStorage.getItem("lal:coi-reload")) {
      sessionStorage.setItem("lal:coi-reload", "1");
      location.reload();
    }
  });
}
