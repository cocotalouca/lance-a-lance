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

// MARK: - Rating na partida

/**
 * Precisão típica por faixa de rating: [rating, p25, mediana, p75]. Medida em
 * 11.675 lados de partidas públicas do Chess.com (dez/2026; bullet, blitz e
 * rápidas com 12 lances ou mais; 160 jogadores sorteados das listas por país e
 * 120 titulados, com seus adversários), usando a precisão que o próprio
 * Chess.com calculou.
 *
 * A dispersão é grande: dentro de uma mesma faixa, metade das partidas cai
 * numa janela de uns 15 pontos de precisão. Uma partida só diz pouco.
 */
const ACCURACY_BY_RATING: [number, number, number, number][] = [
  [300, 52.2, 63.4, 73.3],
  [500, 57.9, 68.2, 77.2],
  [700, 59.7, 69.5, 79.1],
  [900, 64.8, 74.2, 81.7],
  [1100, 64.7, 74.5, 81.4],
  [1300, 67.8, 75.5, 82.7],
  [1500, 69.5, 76.6, 82.7],
  [1700, 69.0, 77.9, 83.3],
  [1900, 72.5, 80.1, 85.1],
  [2100, 74.1, 81.4, 87.3],
  [2300, 73.3, 80.1, 86.9],
  [2500, 75.6, 82.0, 88.4],
  [2700, 77.3, 83.1, 88.8],
  [2900, 76.7, 82.6, 87.8],
  [3100, 80.9, 85.9, 91.4],
  [3300, 82.8, 88.5, 93.5],
];

/** Mediana e desvio da precisão esperada para um rating (interpolado). */
function expectedAccuracy(rating: number): { median: number; sd: number } {
  const t = ACCURACY_BY_RATING;
  let row: [number, number, number, number];
  if (rating <= t[0][0]) row = t[0];
  else if (rating >= t[t.length - 1][0]) {
    // Acima da última faixa: a precisão segue subindo devagar.
    const [r, lo, m, hi] = t[t.length - 1];
    const up = 0.0035 * (rating - r);
    row = [rating, lo + up, m + up, Math.min(99, hi + up)];
  } else {
    const i = t.findIndex((x) => x[0] >= rating) - 1;
    const [r0, l0, m0, h0] = t[i];
    const [r1, l1, m1, h1] = t[i + 1];
    const k = (rating - r0) / (r1 - r0);
    row = [rating, l0 + k * (l1 - l0), m0 + k * (m1 - m0), h0 + k * (h1 - h0)];
  }
  return { median: row[2], sd: (row[3] - row[1]) / 1.349 };
}

/**
 * Rating na partida: a estimativa bayesiana de "que rating costuma jogar com
 * essa precisão". Com o rating real do jogador, ele é o ponto de partida (desvio
 * de 400) e a precisão puxa para cima ou para baixo; sem ele (PGN colado), parte
 * de uma distribuição plana. Partidas curtas pesam menos.
 */
export function performanceRating(accuracy: number, moves: number, realRating?: number): number | null {
  if (moves < 5) return null;
  const widen = Math.max(0.8, Math.min(2, Math.sqrt(35 / moves)));
  let weight = 0;
  let total = 0;
  // Sem rating real, a busca fica entre 100 e 3300 (as faixas medidas); com ele,
  // vai além, para não puxar para baixo quem já está no topo.
  const ceiling = realRating ? 4200 : 3300;
  for (let r = 100; r <= ceiling; r += 25) {
    const { median, sd } = expectedAccuracy(r);
    const spread = sd * widen;
    const likelihood = Math.exp(-0.5 * ((accuracy - median) / spread) ** 2) / spread;
    const prior = realRating ? Math.exp(-0.5 * ((r - realRating) / 400) ** 2) : 1;
    weight += likelihood * prior;
    total += likelihood * prior * r;
  }
  return Math.max(100, Math.min(3500, Math.round(total / weight / 25) * 25));
}

export function classificationIcon(c: Classification) {
  return CLASSIFICATION_INFO[c];
}
