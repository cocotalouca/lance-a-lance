import { defineConfig } from "vite";

// Isolamento de origem no servidor local (no site publicado, quem põe esses
// cabeçalhos é o public/sw.js). Libera o Stockfish multithread.
const isolation = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
};

// Caminhos relativos: o site funciona em qualquer subpasta, como
// usuario.github.io/nome-do-repositorio, sem configurar nada.
export default defineConfig({
  base: "./",
  server: { headers: isolation },
  preview: { headers: isolation },
});
