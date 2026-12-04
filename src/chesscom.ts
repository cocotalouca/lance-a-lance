// Leitura das partidas pela API pública do Chess.com (api.chess.com/pub).
// A API é aberta, sem chave, e responde com CORS liberado: o navegador do
// próprio usuário faz as chamadas, sem servidor no meio.

const API = "https://api.chess.com/pub";

export type TimeClass = "bullet" | "blitz" | "rapid" | "daily" | string;

export interface PlayerSide {
  username: string;
  rating: number;
  result: string;
}

export interface ChessComGame {
  url: string;
  pgn?: string;
  end_time: number;
  rated: boolean;
  time_class: TimeClass;
  time_control: string;
  rules: string;
  white: PlayerSide;
  black: PlayerSide;
  accuracies?: { white: number; black: number };
}

export class ChessComError extends Error {}

async function getJSON<T>(url: string): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, { headers: { Accept: "application/json" } });
  } catch {
    throw new ChessComError("Sem conexão com o Chess.com. Confira a internet e tente de novo.");
  }
  if (response.status === 404) throw new ChessComError("Usuário não encontrado no Chess.com.");
  if (response.status === 429)
    throw new ChessComError("O Chess.com pediu uma pausa. Espere alguns segundos e tente de novo.");
  if (!response.ok) throw new ChessComError(`O Chess.com respondeu com erro ${response.status}.`);
  return (await response.json()) as T;
}

/** Os arquivos mensais de partidas, do mais recente para o mais antigo. */
export async function fetchArchives(username: string): Promise<string[]> {
  const name = encodeURIComponent(username.trim().toLowerCase());
  const data = await getJSON<{ archives: string[] }>(`${API}/player/${name}/games/archives`);
  return [...(data.archives ?? [])].reverse();
}

/** As partidas de um mês, da mais recente para a mais antiga. */
export async function fetchMonth(archiveUrl: string): Promise<ChessComGame[]> {
  const data = await getJSON<{ games: ChessComGame[] }>(archiveUrl);
  return [...(data.games ?? [])].sort((a, b) => b.end_time - a.end_time);
}

/** "2026/11" a partir da URL do arquivo mensal. */
export function archiveLabel(archiveUrl: string): string {
  const match = archiveUrl.match(/(\d{4})\/(\d{2})$/);
  if (!match) return archiveUrl;
  const date = new Date(Number(match[1]), Number(match[2]) - 1, 1);
  return date.toLocaleDateString("pt-BR", { month: "long", year: "numeric" });
}

/** Identificador estável da partida, usado no cache e no endereço da página. */
export function gameId(game: ChessComGame): string {
  const match = game.url.match(/\/game\/(?:live|daily)\/(\d+)/);
  return match ? `cc-${match[1]}` : `cc-${game.end_time}`;
}

export function isAnalyzable(game: ChessComGame): boolean {
  return game.rules === "chess" && !!game.pgn;
}

const DRAW_RESULTS = new Set([
  "agreed",
  "repetition",
  "stalemate",
  "insufficient",
  "50move",
  "timevsinsufficient",
]);

export type Outcome = "win" | "loss" | "draw";

/** O resultado da partida do ponto de vista do usuário pesquisado. */
export function outcomeFor(game: ChessComGame, username: string): Outcome {
  const me = sideOf(game, username);
  const mine = me === "white" ? game.white.result : game.black.result;
  if (mine === "win") return "win";
  if (DRAW_RESULTS.has(mine)) return "draw";
  return "loss";
}

export function sideOf(game: ChessComGame, username: string): "white" | "black" {
  return game.black.username.toLowerCase() === username.trim().toLowerCase() ? "black" : "white";
}

const RESULT_TEXT: Record<string, string> = {
  checkmated: "xeque-mate",
  timeout: "tempo",
  resigned: "abandono",
  abandoned: "abandono",
  agreed: "acordo",
  repetition: "repetição",
  stalemate: "afogamento",
  insufficient: "material insuficiente",
  "50move": "regra dos 50 lances",
  timevsinsufficient: "tempo × material insuficiente",
  lose: "derrota",
  kingofthehill: "rei no centro",
  threecheck: "três xeques",
  bughousepartnerlose: "derrota do parceiro",
};

/** Como a partida terminou, em português: "por abandono", "por tempo"… */
export function endingText(game: ChessComGame): string {
  const loser = game.white.result === "win" ? game.black.result : game.white.result;
  const text = RESULT_TEXT[loser];
  return text ? `por ${text}` : "";
}

export const TIME_CLASS_LABEL: Record<string, string> = {
  bullet: "Bullet",
  blitz: "Blitz",
  rapid: "Rápida",
  daily: "Diária",
};
