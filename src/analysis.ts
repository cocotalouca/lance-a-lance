// Da partida às avaliações, e das avaliações ao julgamento de cada lance.
//
// O critério é o da chance de vitória: um lance é julgado pelo quanto ele
// custou, em pontos esperados (0 a 1), comparado com o melhor lance da posição.
// A curva que converte centipeões em chance de vitória é a do Lichess, a mesma
// que o ChessIAnalyzer usa; a precisão por partida segue a fórmula publicada
// pelo Lichess (média ponderada pela volatilidade e média harmônica).

import { Chess, type Move, type Square, type PieceSymbol } from "chess.js";
import type { EngineLine, PositionAnalysis, Score } from "./engine";

// MARK: - A partida

export interface Ply {
  /** Índice do lance na partida, a partir de 0. */
  index: number;
  san: string;
  uci: string;
  color: "w" | "b";
  /** Número do lance como aparece na notação (1. e4 e5 → 1). */
  moveNumber: number;
  fenBefore: string;
  fenAfter: string;
  from: Square;
  to: Square;
  piece: PieceSymbol;
  captured?: PieceSymbol;
  /** Relógio restante depois do lance, quando o PGN traz [%clk]. */
  clock?: string;
}

export interface ParsedGame {
  headers: Record<string, string>;
  startFen: string;
  plies: Ply[];
  /** Todas as posições: a inicial e a depois de cada lance (plies.length + 1). */
  fens: string[];
}

export function parseGame(pgn: string): ParsedGame {
  const chess = new Chess();
  chess.loadPgn(pgn);
  const headers = chess.getHeaders();
  const clocks = [...pgn.matchAll(/\[%clk\s+([\d:.]+)\]/g)].map((m) => m[1]);
  const history: Move[] = chess.history({ verbose: true });
  const startFen = history[0]?.before ?? chess.fen();
  const plies = history.map((move, index): Ply => {
    const fullmove = Number(move.before.split(" ")[5] ?? 1);
    return {
      index,
      san: move.san,
      uci: move.lan,
      color: move.color,
      moveNumber: fullmove,
      fenBefore: move.before,
      fenAfter: move.after,
      from: move.from,
      to: move.to,
      piece: move.piece,
      captured: move.captured,
      clock: clocks[index],
    };
  });
  return { headers, startFen, plies, fens: [startFen, ...plies.map((p) => p.fenAfter)] };
}

// MARK: - Avaliação

/** Pontos esperados das brancas, de 0 a 1, pela curva logística do Lichess. */
export function whiteExpected(score: Score): number {
  if ("mate" in score) return score.mate > 0 ? 1 : score.mate < 0 ? 0 : 0.5;
  const cp = Math.max(-1500, Math.min(1500, score.cp));
  return 1 / (1 + Math.exp(-0.00368208 * cp));
}

export function scoreText(score: Score): string {
  if ("mate" in score) {
    if (score.mate === 0) return "#";
    return score.mate > 0 ? `M${score.mate}` : `−M${-score.mate}`;
  }
  const pawns = score.cp / 100;
  if (Math.abs(pawns) < 0.005) return "0.00";
  return `${pawns > 0 ? "+" : "−"}${Math.abs(pawns).toFixed(2)}`;
}

/**
 * A avaliação de uma posição final, que não vai para o motor: mate é derrota de
 * quem está para jogar; afogamento e empates por regra valem zero.
 */
export function terminalAnalysis(fen: string): PositionAnalysis | null {
  const chess = new Chess(fen);
  if (chess.isCheckmate()) {
    // mate 0: quem está para jogar levou mate (ver positionExpected).
    return { lines: [{ score: { mate: 0 }, pv: [] }], depth: 99 };
  }
  if (chess.isStalemate() || chess.isInsufficientMaterial()) {
    return { lines: [{ score: { cp: 0 }, pv: [] }], depth: 99 };
  }
  return null;
}

/** Pontos esperados das brancas numa posição analisada. */
export function positionExpected(fen: string, analysis: PositionAnalysis): number {
  const best = analysis.lines[0];
  if (!best) return 0.5;
  if ("mate" in best.score && best.score.mate === 0) {
    // Mate já no tabuleiro: perde quem está para jogar.
    return fen.split(" ")[1] === "w" ? 0 : 1;
  }
  return whiteExpected(best.score);
}

// MARK: - Julgamento

export type Classification =
  | "brilliant"
  | "great"
  | "best"
  | "book"
  | "forced"
  | "excellent"
  | "good"
  | "inaccuracy"
  | "mistake"
  | "miss"
  | "blunder";

export const CLASSIFICATIONS: Classification[] = [
  "brilliant",
  "great",
  "best",
  "excellent",
  "good",
  "book",
  "forced",
  "inaccuracy",
  "mistake",
  "miss",
  "blunder",
];

export const CLASSIFICATION_INFO: Record<
  Classification,
  { label: string; symbol: string; color: string; phrase: string }
> = {
  brilliant: { label: "Brilhante", symbol: "!!", color: "#26c2a3", phrase: "é brilhante" },
  great: { label: "Lance único", symbol: "!", color: "#5c8bb0", phrase: "é o único lance bom" },
  best: { label: "Melhor", symbol: "★", color: "#81b64c", phrase: "é o melhor lance" },
  excellent: { label: "Excelente", symbol: "✓", color: "#96bc4b", phrase: "é excelente" },
  good: { label: "Bom", symbol: "✓", color: "#95b776", phrase: "é bom" },
  book: { label: "Livro", symbol: "📖", color: "#a88865", phrase: "é lance de livro" },
  forced: { label: "Forçado", symbol: "→", color: "#97a3ad", phrase: "é forçado" },
  inaccuracy: { label: "Imprecisão", symbol: "?!", color: "#f7c631", phrase: "é uma imprecisão" },
  mistake: { label: "Erro", symbol: "?", color: "#ffa459", phrase: "é um erro" },
  miss: { label: "Chance perdida", symbol: "✕", color: "#ff7769", phrase: "deixa passar a chance" },
  blunder: { label: "Capivarada", symbol: "??", color: "#fa412d", phrase: "é uma capivarada" },
};

export interface MoveReview {
  classification: Classification;
  /** Pontos esperados perdidos pelo lance, de 0 a 1, do ponto de vista de quem jogou. */
  loss: number;
  /** Precisão do lance, de 0 a 100. */
  accuracy: number;
  /** Avaliação depois do lance (brancas). */
  scoreAfter: Score;
  /** O melhor lance da posição anterior, em UCI, e a linha que o segue. */
  bestLine?: EngineLine;
  /** Avaliação se o melhor lance tivesse sido jogado (brancas). */
  bestScore?: Score;
}

const PIECE_VALUE: Record<PieceSymbol, number> = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 100 };

/**
 * Um sacrifício: a peça que acabou de se mover fica onde o adversário pode
 * tomá-la com lucro — sem defesa, ou atacada por uma peça de menor valor.
 */
function isSacrifice(ply: Ply): boolean {
  if (ply.piece === "p" || ply.piece === "k") return false;
  const value = PIECE_VALUE[ply.piece];
  // Trocar por algo de valor igual ou maior não é sacrifício.
  if (ply.captured && PIECE_VALUE[ply.captured] >= value) return false;
  const chess = new Chess(ply.fenAfter);
  const opponent = ply.color === "w" ? "b" : "w";
  const attackers = chess.attackers(ply.to, opponent);
  if (attackers.length === 0) return false;
  const defended = chess.attackers(ply.to, ply.color).length > 0;
  const cheapest = Math.min(
    ...attackers.map((sq) => PIECE_VALUE[chess.get(sq)?.type ?? "k"]),
  );
  return !defended || cheapest < value;
}

/** Retomar a peça que acabou de ser capturada raramente é "o único lance". */
function isRecapture(ply: Ply, previous?: Ply): boolean {
  return !!previous?.captured && !!ply.captured && previous.to === ply.to;
}

function moveAccuracy(winBefore: number, winAfter: number): number {
  // winBefore/winAfter em 0..100, do ponto de vista de quem jogou.
  if (winAfter >= winBefore) return 100;
  const raw = 103.1668100711649 * Math.exp(-0.04354415386753951 * (winBefore - winAfter)) - 3.166924740191411;
  return Math.max(0, Math.min(100, raw + 1));
}

/**
 * Julga um lance a partir das análises da posição antes e depois dele.
 * `previous` é o julgamento do lance anterior (do adversário).
 */
export function reviewMove(
  ply: Ply,
  before: PositionAnalysis,
  after: PositionAnalysis,
  previousPly?: Ply,
  previous?: MoveReview,
  context: { book?: boolean; forced?: boolean } = {},
): MoveReview {
  const sign = ply.color === "w" ? 1 : -1;
  const mover = (white: number) => (sign === 1 ? white : 1 - white);

  const expectedBest = mover(positionExpected(ply.fenBefore, before));
  const expectedPlayed = mover(positionExpected(ply.fenAfter, after));
  const best = before.lines[0];
  // Dar mate é sempre o melhor lance, mesmo que o motor tenha listado outro mate.
  const mates = ply.san.endsWith("#");
  const playedBest = best?.pv[0] === ply.uci || mates;
  const loss = playedBest ? 0 : Math.max(0, expectedBest - expectedPlayed);
  const accuracy = moveAccuracy(expectedBest * 100, expectedPlayed * 100);
  const scoreAfter = after.lines[0]?.score ?? { cp: 0 };

  let classification: Classification;
  if (context.forced) classification = "forced";
  else if (context.book && loss <= 0.05) classification = "book";
  else if (playedBest) classification = "best";
  else if (loss <= 0.02) classification = "excellent";
  else if (loss <= 0.05) classification = "good";
  else if (loss <= 0.1) classification = "inaccuracy";
  else if (loss <= 0.2) classification = "mistake";
  else classification = "blunder";

  // Brilhante: um sacrifício que é o melhor lance (ou quase), sem já estar
  // tudo decidido e sem entregar a partida.
  if (
    (classification === "best" || classification === "excellent") &&
    expectedPlayed >= 0.5 &&
    expectedBest < 0.97 &&
    isSacrifice(ply)
  ) {
    classification = "brilliant";
  }

  // Lance único: o melhor lance, quando a segunda opção do motor era muito pior.
  if (classification === "best" && before.lines[1] && !isRecapture(ply, previousPly)) {
    const second = mover(whiteExpected(before.lines[1].score));
    if (expectedBest - second >= 0.2 && expectedBest >= 0.3 && expectedBest <= 0.97) {
      classification = "great";
    }
  }

  // Chance perdida: o adversário acabou de errar feio e o lance devolve a
  // vantagem sem chegar a perder a partida.
  if (
    (classification === "mistake" || classification === "blunder") &&
    (previous?.classification === "mistake" || previous?.classification === "blunder") &&
    expectedBest >= 0.6 &&
    expectedPlayed >= 0.35
  ) {
    classification = "miss";
  }

  return {
    classification,
    loss,
    accuracy,
    scoreAfter,
    bestLine: playedBest ? undefined : best,
    bestScore: best?.score,
  };
}

// MARK: - Precisão da partida

function stdDev(values: number[]): number {
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const variance = values.reduce((a, b) => a + (b - mean) ** 2, 0) / values.length;
  return Math.sqrt(variance);
}

function harmonicMean(values: number[]): number {
  if (values.length === 0) return 0;
  return values.length / values.reduce((sum, v) => sum + 1 / Math.max(v, 0.1), 0);
}

/**
 * Precisão de cada lado, de 0 a 100. `whiteWins` traz a chance de vitória das
 * brancas (0..100) em cada posição, a inicial incluída.
 */
export function gameAccuracy(
  plies: Ply[],
  reviews: MoveReview[],
  whiteWins: number[],
): { white: number; black: number } {
  const n = plies.length;
  const windowSize = Math.max(2, Math.min(8, Math.floor(n / 10)));
  const windows: number[][] = [];
  const head = whiteWins.slice(0, windowSize);
  for (let i = 0; i < Math.min(windowSize, whiteWins.length) - 2; i++) windows.push(head);
  for (let i = 0; i + windowSize <= whiteWins.length; i++) windows.push(whiteWins.slice(i, i + windowSize));
  const weights = windows.map((w) => Math.max(0.5, Math.min(12, stdDev(w))));

  const side = (color: "w" | "b") => {
    const accs: number[] = [];
    let weighted = 0;
    let totalWeight = 0;
    plies.forEach((ply, i) => {
      if (ply.color !== color || !reviews[i]) return;
      const weight = weights[i] ?? 1;
      accs.push(reviews[i].accuracy);
      weighted += reviews[i].accuracy * weight;
      totalWeight += weight;
    });
    if (accs.length === 0) return 0;
    return (weighted / totalWeight + harmonicMean(accs)) / 2;
  };
  return { white: side("w"), black: side("b") };
}
