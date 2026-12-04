// O relatório da partida, além do julgamento de cada lance: a explicação em
// palavras (no estilo de um treinador), a nota de cada fase e uma estimativa do
// nível de jogo.
//
// As explicações saem de fatos que o motor e as regras confirmam: mate à vista,
// material ganho ou perdido na linha principal, sacrifício, lance único. Não há
// texto inventado: quando nada disso se aplica, a explicação fala só da
// avaliação.

import { Chess, type PieceSymbol, type Square } from "chess.js";
import type { PositionAnalysis, Score } from "./engine";
import { CLASSIFICATION_INFO, type Classification, type MoveReview, type ParsedGame, type Ply } from "./analysis";

const VALUE: Record<PieceSymbol, number> = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
const NAME: Record<PieceSymbol, string> = {
  p: "o peão",
  n: "o cavalo",
  b: "o bispo",
  r: "a torre",
  q: "a dama",
  k: "o rei",
};

function material(chess: Chess): number {
  let total = 0;
  for (const row of chess.board()) {
    for (const piece of row) {
      if (piece) total += (piece.color === "w" ? 1 : -1) * VALUE[piece.type];
    }
  }
  return total;
}

interface LineOutcome {
  /** Material (brancas − pretas) ao fim da linha. */
  material: number;
  /** Primeira captura feita pelo lado `by` na linha. */
  firstCapture?: { san: string; piece: PieceSymbol; square: Square };
}

/** Joga até `plies` lances da linha e mede o material no fim. */
function playLine(fen: string, pv: string[], plies: number, by?: "w" | "b"): LineOutcome {
  const chess = new Chess(fen);
  let firstCapture: LineOutcome["firstCapture"];
  for (const uci of pv.slice(0, plies)) {
    try {
      const move = chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
      if (by && !firstCapture && move.color === by && move.captured) {
        firstCapture = { san: move.san, piece: move.captured, square: move.to };
      }
    } catch {
      break;
    }
  }
  return { material: material(chess), firstCapture };
}

function mateFor(score: Score | undefined, color: "w" | "b"): number | null {
  if (!score || !("mate" in score) || score.mate === 0) return null;
  const forWhite = score.mate > 0;
  if ((color === "w") !== forWhite) return null;
  return Math.abs(score.mate);
}

function verdict(expectedMover: number, colorName: string): string {
  if (expectedMover >= 0.9) return `As ${colorName} estão ganhando.`;
  if (expectedMover >= 0.7) return `As ${colorName} têm vantagem clara.`;
  if (expectedMover >= 0.57) return `As ${colorName} estão um pouco melhor.`;
  if (expectedMover > 0.43) return "A posição está equilibrada.";
  if (expectedMover > 0.3) return `As ${colorName} estão um pouco pior.`;
  if (expectedMover > 0.1) return `As ${colorName} estão em desvantagem clara.`;
  return `As ${colorName} estão perdidas.`;
}

/** Frases que explicam o lance. */
export function explainMove(
  ply: Ply,
  review: MoveReview,
  before: PositionAnalysis,
  after: PositionAnalysis,
  expectedAfterWhite: number,
  openingName?: string,
): string[] {
  const out: string[] = [];
  const me = ply.color;
  const them = me === "w" ? "b" : "w";
  const sign = me === "w" ? 1 : -1;
  const colorName = me === "w" ? "brancas" : "pretas";
  const c: Classification = review.classification;

  if (c === "book") {
    out.push(openingName ? `Lance de livro: ${openingName}.` : "Lance de livro, conhecido da teoria de aberturas.");
    return out;
  }
  if (c === "forced") {
    out.push("Era o único lance legal.");
    return out;
  }
  if (new Chess(ply.fenAfter).isCheckmate()) {
    out.push("Xeque-mate!");
    return out;
  }

  const best = before.lines[0];
  const reply = after.lines[0];
  const mateWasThere = mateFor(best?.score, me);
  const mateNow = mateFor(reply?.score, me);
  const mateAgainst = mateFor(reply?.score, them);

  if (mateAgainst !== null) {
    out.push(mateAgainst === 1 ? "Permite mate no lance seguinte." : `Permite mate em ${mateAgainst}.`);
  } else if (mateWasThere !== null && mateNow === null && c !== "best") {
    out.push(`Havia mate em ${mateWasThere}.`);
  } else if (mateNow !== null) {
    out.push(mateNow === 1 ? "Ameaça mate no próximo lance." : `Força mate em ${mateNow}.`);
  }

  if (c === "brilliant") {
    out.push(`Sacrifica ${NAME[ply.piece]} — e o motor confirma que funciona.`);
  } else if (c === "great") {
    out.push("Era o único lance que segurava a posição: as alternativas eram bem piores.");
  } else if (c === "miss") {
    out.push("O adversário tinha acabado de errar, e este lance deixa a chance escapar.");
  }

  // Material: o que a linha jogada rende comparado com a melhor linha.
  if (mateAgainst === null && mateNow === null && best && reply) {
    const start = material(new Chess(ply.fenBefore));
    const played = playLine(ply.fenAfter, reply.pv, 6, them);
    const ideal = playLine(ply.fenBefore, best.pv, 7, me);
    const versusBest = sign * (played.material - ideal.material);
    const gained = sign * (played.material - start);
    const bad = ["inaccuracy", "mistake", "miss", "blunder"].includes(c);
    if (bad && versusBest <= -2 && played.firstCapture) {
      out.push(
        `Perde material: depois de ${played.firstCapture.san}, o adversário fica com ${NAME[played.firstCapture.piece]} de ${played.firstCapture.square}.`,
      );
    } else if (bad && sign * (ideal.material - start) >= 2 && ideal.firstCapture && review.bestLine) {
      out.push(`Deixa de ganhar ${NAME[ideal.firstCapture.piece]} de ${ideal.firstCapture.square}.`);
    } else if (!bad && gained >= 2 && ply.captured) {
      out.push(`Ganha ${NAME[ply.captured]}.`);
    } else if (!bad && gained >= 2) {
      out.push("Ganha material.");
    }
  }

  if (out.length === 0 || ["inaccuracy", "mistake", "blunder"].includes(c)) {
    const mover = (w: number) => (me === "w" ? w : 1 - w);
    out.push(verdict(mover(expectedAfterWhite), colorName));
  }
  return out;
}

// MARK: - Fases

export type Phase = 0 | 1 | 2;
export const PHASE_LABEL = ["Abertura", "Meio-jogo", "Final"] as const;

function minorsAndMajors(fen: string): number {
  const placement = fen.split(" ")[0];
  return (placement.match(/[nbrqNBRQ]/g) ?? []).length;
}

/**
 * A fase de cada lance. A abertura vai até o fim do livro (ou, fora dele, até
 * as peças começarem a sair do tabuleiro); o final começa quando restam seis
 * peças ou menos, sem contar reis e peões.
 */
export function phases(game: ParsedGame, bookPlies: number): Phase[] {
  let phase: Phase = 0;
  return game.plies.map((ply) => {
    const pieces = minorsAndMajors(ply.fenBefore);
    if (phase < 2 && pieces <= 6) phase = 2;
    else if (phase === 0 && ply.index >= bookPlies && (ply.index >= 20 || pieces <= 10)) phase = 1;
    return phase;
  });
}

export interface PhaseRating {
  accuracy: number;
  classification: Classification;
}

function ratingIcon(accuracy: number): Classification {
  if (accuracy >= 97) return "best";
  if (accuracy >= 88) return "excellent";
  if (accuracy >= 75) return "good";
  if (accuracy >= 60) return "inaccuracy";
  if (accuracy >= 45) return "mistake";
  return "blunder";
}

/** Nota de cada fase para cada lado: a precisão média dos lances dela. */
export function phaseRatings(game: ParsedGame, reviews: (MoveReview | undefined)[], phaseOf: Phase[]) {
  const result: Record<"w" | "b", (PhaseRating | null)[]> = { w: [null, null, null], b: [null, null, null] };
  for (const color of ["w", "b"] as const) {
    for (const phase of [0, 1, 2] as const) {
      const accs = game.plies
        .map((ply, i) => (ply.color === color && phaseOf[i] === phase ? reviews[i] : undefined))
        .filter((r): r is MoveReview => !!r)
        .map((r) => r.accuracy);
      if (!accs.length) continue;
      const accuracy = accs.reduce((a, b) => a + b, 0) / accs.length;
      result[color][phase] = { accuracy, classification: phase === 0 && accuracy >= 97 ? "book" : ratingIcon(accuracy) };
    }
  }
  return result;
}

// MARK: - Nível estimado

function centipawns(fen: string, analysis: PositionAnalysis): number {
  const score = analysis.lines[0]?.score;
  if (!score) return 0;
  if ("mate" in score) {
    if (score.mate === 0) return fen.split(" ")[1] === "w" ? -1000 : 1000;
    return score.mate > 0 ? 1000 : -1000;
  }
  return Math.max(-1000, Math.min(1000, score.cp));
}

/**
 * Uma estimativa do nível de jogo na partida, a partir da perda média em
 * centipeões (ACPL). É uma aproximação: serve para comparar partidas, não para
 * substituir um rating.
 */
export function estimatedRating(game: ParsedGame, positions: (PositionAnalysis | null)[], color: "w" | "b"): number | null {
  const losses: number[] = [];
  game.plies.forEach((ply, i) => {
    const before = positions[i];
    const after = positions[i + 1];
    if (ply.color !== color || !before || !after) return;
    const sign = color === "w" ? 1 : -1;
    const loss = sign * (centipawns(ply.fenBefore, before) - centipawns(ply.fenAfter, after));
    losses.push(Math.max(0, Math.min(1000, loss)));
  });
  if (losses.length < 5) return null;
  const acpl = losses.reduce((a, b) => a + b, 0) / losses.length;
  const rating = 3100 * Math.exp(-0.0095 * acpl);
  return Math.max(100, Math.min(3200, Math.round(rating / 25) * 25));
}

export function classificationIcon(c: Classification) {
  return CLASSIFICATION_INFO[c];
}
