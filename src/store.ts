// Cache local das análises e das partidas, no localStorage do navegador.
//
// Guarda as avaliações cruas do motor, não os julgamentos: assim, ajustar o
// critério de classificação não obriga a reanalisar nada.

import type { EngineFlavor, PositionAnalysis } from "./engine";

const PREFIX = "lal:v1:";
const INDEX_KEY = `${PREFIX}index`;
const MAX_GAMES = 150;

export interface StoredGame {
  id: string;
  pgn: string;
  /** Rótulo para a lista: "fulano × ciclano". */
  title: string;
  /** De onde veio: link do Chess.com, ou vazio para PGN colado. */
  url?: string;
  savedAt: number;
}

export interface StoredAnalysis {
  depth: number;
  /** Motor que fez a análise; ausente nas análises antigas (lite). */
  engine?: EngineFlavor;
  positions: (PositionAnalysis | null)[];
  /** A segunda passada, nos lances decisivos, já foi feita. */
  verified?: boolean;
}

function read<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function write(key: string, value: unknown) {
  const raw = JSON.stringify(value);
  try {
    localStorage.setItem(key, raw);
  } catch {
    // Cheio: libera as partidas mais antigas e tenta de novo uma vez.
    evict(Math.ceil(MAX_GAMES / 3));
    try {
      localStorage.setItem(key, raw);
    } catch {
      /* sem espaço: segue sem cache */
    }
  }
}

function index(): string[] {
  return read<string[]>(INDEX_KEY) ?? [];
}

function touch(id: string) {
  const ids = index().filter((x) => x !== id);
  ids.unshift(id);
  write(INDEX_KEY, ids);
  if (ids.length > MAX_GAMES) evict(ids.length - MAX_GAMES);
}

function evict(count: number) {
  const ids = index();
  const removed = ids.splice(ids.length - count, count);
  for (const id of removed) {
    localStorage.removeItem(`${PREFIX}game:${id}`);
    localStorage.removeItem(`${PREFIX}analysis:${id}`);
  }
  localStorage.setItem(INDEX_KEY, JSON.stringify(ids));
}

export function saveGame(game: StoredGame) {
  write(`${PREFIX}game:${game.id}`, game);
  touch(game.id);
}

export function loadGame(id: string): StoredGame | null {
  return read<StoredGame>(`${PREFIX}game:${id}`);
}

export function saveAnalysis(id: string, analysis: StoredAnalysis) {
  write(`${PREFIX}analysis:${id}`, analysis);
}

export function loadAnalysis(id: string): StoredAnalysis | null {
  return read<StoredAnalysis>(`${PREFIX}analysis:${id}`);
}

/** Resumo para a lista de partidas: precisão já calculada, se houver. */
export function saveSummary(id: string, summary: { white: number; black: number }) {
  write(`${PREFIX}summary:${id}`, summary);
}

export function loadSummary(id: string): { white: number; black: number } | null {
  return read(`${PREFIX}summary:${id}`);
}

export function recentGames(): StoredGame[] {
  return index()
    .map((id) => loadGame(id))
    .filter((g): g is StoredGame => !!g);
}

export const prefs = {
  get username(): string {
    return localStorage.getItem(`${PREFIX}username`) ?? "";
  },
  set username(value: string) {
    localStorage.setItem(`${PREFIX}username`, value);
  },
  get depth(): number {
    return Number(localStorage.getItem(`${PREFIX}depth`)) || 16;
  },
  set depth(value: number) {
    localStorage.setItem(`${PREFIX}depth`, String(value));
  },
  get engine(): EngineFlavor {
    return localStorage.getItem(`${PREFIX}engine`) === "full" ? "full" : "lite";
  },
  set engine(value: EngineFlavor) {
    localStorage.setItem(`${PREFIX}engine`, value);
  },
  get sound(): boolean {
    return localStorage.getItem(`${PREFIX}sound`) !== "off";
  },
  set sound(value: boolean) {
    localStorage.setItem(`${PREFIX}sound`, value ? "on" : "off");
  },
  get liveEngine(): boolean {
    return localStorage.getItem(`${PREFIX}live`) !== "off";
  },
  set liveEngine(value: boolean) {
    localStorage.setItem(`${PREFIX}live`, value ? "on" : "off");
  },
};
