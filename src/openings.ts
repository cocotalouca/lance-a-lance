// Livro de aberturas: posição (FEN sem os contadores) → [ECO, nome].
// Os dados vêm do lichess-org/chess-openings (domínio público), convertidos por
// scripts/build-openings.mjs. Carregados sob demanda: ~90 KB comprimidos.

export type Book = Record<string, [string, string]>;

let pending: Promise<Book> | null = null;

export function loadBook(): Promise<Book> {
  pending ??= import("./openings.json").then((m) => m.default as unknown as Book);
  return pending;
}

export function bookKey(fen: string): string {
  return fen.split(" ").slice(0, 4).join(" ");
}
