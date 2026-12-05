// A fila de partidas a analisar. Uma partida por vez, com todos os motores do
// EnginePool dividindo as posições dela. O progresso vai para o cache a cada
// posição, então interromper (fechar a aba, trocar de partida) não perde nada.

import { EnginePool, type EngineFlavor, type PositionAnalysis } from "./engine";
import { parseGame, terminalAnalysis, reviewMove, gameAccuracy, positionExpected, type MoveReview, type ParsedGame } from "./analysis";
import { Chess } from "chess.js";
import { bookKey, loadBook, type Book } from "./openings";
import { performanceRating, phaseRatings, phases, type Phase } from "./report";
import { loadAnalysis, loadGame, saveAnalysis, saveSummary, prefs, type StoredAnalysis } from "./store";

export type Status = "queued" | "running" | "done" | "error";

export interface Progress {
  status: Status;
  done: number;
  total: number;
  /** Baixando o motor: bytes recebidos e total. */
  download?: { loaded: number; total: number };
  /** Motor baixado, abrindo (compilando o .wasm). */
  starting?: boolean;
  /** Segunda passada, mais funda, nos lances decisivos. */
  verifying?: { done: number; total: number };
  error?: string;
}

const STRENGTH: Record<EngineFlavor, number> = { lite: 0, full: 1 };

/** Uma análise guardada serve se veio de motor igual ou mais forte, com profundidade igual ou maior. */
function usable(analysis: StoredAnalysis, depth: number, flavor: EngineFlavor) {
  return analysis.depth >= depth && STRENGTH[analysis.engine ?? "lite"] >= STRENGTH[flavor];
}

function movetime(depth: number, flavor: EngineFlavor) {
  const base = depth >= 24 ? 15000 : depth >= 20 ? 8000 : 4000;
  return flavor === "full" ? base * 2 : base;
}

class Analyzer extends EventTarget {
  private pool: EnginePool | null = null;
  private queue: string[] = [];
  private running: string | null = null;
  private progress = new Map<string, Progress>();

  /** "6 motores em paralelo", "1 motor com 7 threads"… */
  get description() {
    return this.getPool().description;
  }

  private getPool(): EnginePool {
    if (!this.pool || this.pool.flavor !== prefs.engine) {
      this.pool?.dispose();
      this.pool = new EnginePool(prefs.engine);
    }
    return this.pool;
  }

  status(id: string): Progress | undefined {
    return this.progress.get(id);
  }

  /** Põe na fila. Com `first`, passa à frente (interrompendo a atual). */
  enqueue(id: string, first = false) {
    const cached = loadAnalysis(id);
    const game = loadGame(id);
    if (!game) return;
    if (cached && isComplete(cached, prefs.depth, prefs.engine)) {
      this.progress.set(id, { status: "done", done: 1, total: 1 });
      this.emit(id);
      return;
    }
    if (this.running === id) return;
    this.queue = this.queue.filter((x) => x !== id);
    if (first) {
      this.queue.unshift(id);
      if (this.running) {
        this.queue.splice(1, 0, this.running);
        this.pool?.cancel();
      }
    } else {
      this.queue.push(id);
    }
    if (!this.progress.has(id) || this.progress.get(id)!.status === "done") {
      this.progress.set(id, { status: "queued", done: 0, total: 0 });
    }
    this.emit(id);
    void this.pump();
  }

  cancelAll() {
    for (const id of this.queue) this.progress.delete(id);
    this.queue = [];
    this.pool?.cancel();
  }

  private emit(id: string) {
    this.dispatchEvent(new CustomEvent("progress", { detail: id }));
  }

  private pumping = false;

  private async pump() {
    if (this.pumping) return;
    this.pumping = true;
    try {
      while (this.queue.length) {
        const id = this.queue.shift()!;
        this.running = id;
        const finished = await this.analyze(id);
        this.running = null;
        if (finished) {
          this.progress.set(id, { status: "done", done: 1, total: 1 });
          this.emit(id);
        }
      }
    } finally {
      this.pumping = false;
    }
  }

  private async analyze(id: string): Promise<boolean> {
    const stored = loadGame(id);
    if (!stored) return true;
    const game = parseGame(stored.pgn);
    const depth = prefs.depth;
    const flavor = prefs.engine;
    const cached = loadAnalysis(id);
    const positions: (PositionAnalysis | null)[] =
      cached && usable(cached, depth, flavor) && cached.positions.length === game.fens.length
        ? [...cached.positions]
        : game.fens.map(() => null);

    game.fens.forEach((fen, i) => {
      if (!positions[i]) positions[i] = terminalAnalysis(fen);
    });

    const total = game.fens.length;
    const count = () => positions.filter(Boolean).length;
    this.progress.set(id, { status: "running", done: count(), total });
    this.emit(id);

    const pool = this.getPool();
    if (!pool.started) {
      // Até o primeiro byte do motor chegar (pode levar alguns segundos).
      this.progress.set(id, { status: "running", done: count(), total, starting: true });
      this.emit(id);
    }
    try {
      await pool.prepare((loaded, totalBytes) => {
        this.progress.set(id, { status: "running", done: count(), total, download: { loaded, total: totalBytes } });
        this.emit(id);
      });
    } catch (error) {
      this.progress.set(id, { status: "error", done: count(), total, error: `Não consegui baixar o motor: ${(error as Error).message}` });
      this.emit(id);
      return false;
    }
    if (!pool.started) {
      this.progress.set(id, { status: "running", done: count(), total, starting: true });
      this.emit(id);
      await pool.start();
    }
    this.progress.set(id, { status: "running", done: count(), total });
    this.emit(id);

    const completed = await pool.analyzeAll(
      game.fens,
      { depth, movetime: movetime(depth, flavor), multipv: 2 },
      (index, analysis) => {
        positions[index] = analysis;
        const record: StoredAnalysis = { depth, engine: flavor, positions };
        saveAnalysis(id, record);
        this.progress.set(id, { status: "running", done: count(), total });
        this.emit(id);
      },
      (index) => !!positions[index],
    );
    if (!completed) return false;
    saveAnalysis(id, { depth, engine: flavor, positions, verified: cached?.verified && usable(cached, depth, flavor) });
    const book = await loadBook();

    if (!(cached?.verified && usable(cached, depth, flavor))) {
      // Segunda passada: as posições em volta dos lances que decidem o
      // julgamento (erros, brilhantes, lances únicos) são analisadas de novo,
      // mais fundo. Na profundidade normal um mesmo lance pode oscilar entre
      // "bom" e "erro"; aqui ele se firma.
      const first = summarize(game, positions, book);
      const targets = new Set<number>();
      first.reviews.forEach((review, i) => {
        if (review && DECISIVE.includes(review.classification)) {
          targets.add(i);
          targets.add(i + 1);
        }
      });
      for (const i of [...targets]) if (terminalAnalysis(game.fens[i])) targets.delete(i);
      let verified = 0;
      const verifyTotal = targets.size;
      this.progress.set(id, { status: "running", done: total, total, verifying: { done: 0, total: verifyTotal } });
      this.emit(id);
      const deeper = await pool.analyzeAll(
        game.fens,
        { depth: depth + 4, movetime: movetime(depth, flavor) * 2, multipv: 2 },
        (index, analysis) => {
          positions[index] = analysis;
          verified++;
          saveAnalysis(id, { depth, engine: flavor, positions });
          this.progress.set(id, { status: "running", done: total, total, verifying: { done: verified, total: verifyTotal } });
          this.emit(id);
        },
        (index) => !targets.has(index),
      );
      if (!deeper) return false;
      saveAnalysis(id, { depth, engine: flavor, positions, verified: true });
    }
    const summary = summarize(game, positions, book);
    saveSummary(id, summary.accuracy);
    return true;
  }
}

function isComplete(analysis: StoredAnalysis, depth: number, flavor: EngineFlavor) {
  // A profundidade pedida vale para o registro inteiro: a alcançada por posição
  // pode ficar abaixo quando o teto de tempo corta a busca.
  return usable(analysis, depth, flavor) && analysis.positions.every(Boolean) && !!analysis.verified;
}

/** Julgamentos que merecem uma segunda olhada, mais funda. */
const DECISIVE = ["brilliant", "great", "inaccuracy", "mistake", "miss", "blunder"];

export interface GameSummary {
  reviews: (MoveReview | undefined)[];
  /** Chance das brancas (0..1) por posição, null onde ainda falta análise. */
  whiteExpected: (number | null)[];
  accuracy: { white: number; black: number };
  complete: boolean;
  /** Quantos lances desde o início ficaram no livro de aberturas. */
  bookPlies: number;
  openingName?: string;
  phaseOf: Phase[];
  phaseRatings: ReturnType<typeof phaseRatings>;
  rating: { white: number | null; black: number | null };
}

/** Julgamentos e precisão a partir do que já foi analisado. */
export function summarize(
  game: ParsedGame,
  positions: (PositionAnalysis | null)[],
  book: Book = {},
): GameSummary {
  const whiteExp = game.fens.map((fen, i) => (positions[i] ? positionExpected(fen, positions[i]!) : null));

  // Livro: tudo até a última posição conhecida nos primeiros 40 lances. A
  // tabela só nomeia as posições de chegada de cada linha, e a partida pode
  // chegar a elas por outra ordem de lances; por isso as posições do caminho
  // contam como livro mesmo quando não estão na tabela.
  let bookPlies = 0;
  let openingName: string | undefined;
  if (bookKey(game.startFen) === bookKey(STANDARD)) {
    game.plies.slice(0, 40).forEach((ply, i) => {
      const entry = book[bookKey(ply.fenAfter)];
      if (!entry) return;
      bookPlies = i + 1;
      openingName = entry[1];
    });
  }

  const reviews: (MoveReview | undefined)[] = [];
  game.plies.forEach((ply, i) => {
    const before = positions[i];
    const after = positions[i + 1];
    if (!before || !after) {
      reviews.push(undefined);
      return;
    }
    const forced = new Chess(ply.fenBefore).moves().length === 1;
    reviews.push(reviewMove(ply, before, after, game.plies[i - 1], reviews[i - 1], { book: i < bookPlies, forced }));
  });
  const complete = whiteExp.every((v) => v !== null);
  const accuracy = complete
    ? gameAccuracy(game.plies, reviews as MoveReview[], whiteExp.map((v) => v! * 100))
    : { white: 0, black: 0 };
  const phaseOf = phases(game, bookPlies);
  const ratingOf = (color: "w" | "b") => {
    const moves = game.plies.filter((p) => p.color === color).length;
    const real = Number(color === "w" ? game.headers.WhiteElo : game.headers.BlackElo) || undefined;
    return performanceRating(color === "w" ? accuracy.white : accuracy.black, moves, real);
  };
  return {
    reviews,
    whiteExpected: whiteExp,
    accuracy,
    complete,
    bookPlies,
    openingName,
    phaseOf,
    phaseRatings: phaseRatings(game, reviews, phaseOf),
    rating: complete ? { white: ratingOf("w"), black: ratingOf("b") } : { white: null, black: null },
  };
}

const STANDARD = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

export const analyzer = new Analyzer();
