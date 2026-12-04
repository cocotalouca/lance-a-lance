// Copia os motores Stockfish do node_modules para public/engine,
// onde o site o serve como arquivo estático. Roda sozinho depois do npm install.
import { copyFileSync, mkdirSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const source = join(root, "node_modules", "stockfish", "bin");
const target = join(root, "public", "engine");
// lite e completo, cada um em single-threaded e multithread.
const files = ["stockfish-19-lite-single", "stockfish-19-lite", "stockfish-19-single", "stockfish-19"].flatMap((name) => [`${name}.js`, `${name}.wasm`]);

if (!existsSync(source)) {
  console.warn("stockfish não instalado; pulei a cópia do motor");
  process.exit(0);
}
mkdirSync(target, { recursive: true });
for (const file of files) copyFileSync(join(source, file), join(target, file));
console.log(`motor copiado para public/engine (${files.join(", ")})`);
