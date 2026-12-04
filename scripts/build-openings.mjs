// Gera src/openings.json a partir das tabelas do lichess-org/chess-openings
// (domínio público, CC0), guardadas em data/openings/*.tsv.
// Cada posição de livro (FEN sem os contadores) vira [ECO, nome].
// Rodar de novo só quando atualizar as tabelas: npm run openings
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Chess } from "chess.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dir = join(root, "data", "openings");
const book = {};
for (const file of readdirSync(dir).filter((f) => f.endsWith(".tsv")).sort()) {
  const lines = readFileSync(join(dir, file), "utf8").split("\n").slice(1);
  for (const line of lines) {
    const [eco, name, pgn] = line.split("\t");
    if (!pgn) continue;
    const chess = new Chess();
    chess.loadPgn(pgn.trim());
    const key = chess.fen().split(" ").slice(0, 4).join(" ");
    // Nomes mais longos (mais específicos) ganham na mesma posição.
    if (!book[key] || book[key][1].length < name.length) book[key] = [eco, name];
  }
}
writeFileSync(join(root, "src", "openings.json"), JSON.stringify(book));
console.log(`${Object.keys(book).length} posições de livro`);
