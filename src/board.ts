// O tabuleiro em SVG: casas, peças (conjunto cburnett), último lance, seta do
// melhor lance e o selo com o julgamento do lance na casa de destino.

import type { Square } from "chess.js";

const FILES = "abcdefgh";
const PIECES = `${import.meta.env.BASE_URL}pieces/`;
const SVG_NS = "http://www.w3.org/2000/svg";

export interface BoardState {
  fen: string;
  flipped: boolean;
  lastMove?: { from: Square; to: Square };
  /** Seta do melhor lance, em UCI. */
  arrow?: string;
  badge?: { square: Square; symbol: string; color: string };
  /** Peça escolhida pelo usuário e as casas para onde ela pode ir. */
  selected?: Square;
  targets?: Square[];
  /** Setas extras (linhas do motor), em UCI, com classe CSS. */
  extraArrows?: { uci: string; className: string }[];
}

function el<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number>,
  parent?: Element,
): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  parent?.appendChild(node);
  return node;
}

function coords(square: string, flipped: boolean): [number, number] {
  const file = FILES.indexOf(square[0]);
  const rank = Number(square[1]) - 1;
  return flipped ? [7 - file, rank] : [file, 7 - rank];
}

export function renderBoard(container: HTMLElement, state: BoardState) {
  const svg = el("svg", { viewBox: "0 0 8 8", class: "board", role: "img" });
  svg.setAttribute("aria-label", "Tabuleiro");

  for (let row = 0; row < 8; row++) {
    for (let col = 0; col < 8; col++) {
      const light = (row + col) % 2 === 0;
      el("rect", { x: col, y: row, width: 1, height: 1, class: light ? "sq-light" : "sq-dark" }, svg);
    }
  }

  if (state.lastMove) {
    for (const square of [state.lastMove.from, state.lastMove.to]) {
      const [x, y] = coords(square, state.flipped);
      el("rect", { x, y, width: 1, height: 1, class: "sq-last" }, svg);
    }
  }

  if (state.selected) {
    const [x, y] = coords(state.selected, state.flipped);
    el("rect", { x, y, width: 1, height: 1, class: "sq-selected" }, svg);
  }

  // Coordenadas na borda, como num tabuleiro de verdade.
  for (let i = 0; i < 8; i++) {
    const file = state.flipped ? FILES[7 - i] : FILES[i];
    const rank = state.flipped ? i + 1 : 8 - i;
    el("text", { x: i + 0.94, y: 7.95, class: `coord ${(i + 7) % 2 === 0 ? "on-light" : "on-dark"}`, "text-anchor": "end" }, svg).textContent = file;
    el("text", { x: 0.05, y: i + 0.2, class: `coord ${i % 2 === 0 ? "on-dark" : "on-light"}` }, svg).textContent = String(rank);
  }

  const placement = state.fen.split(" ")[0];
  placement.split("/").forEach((rankText, r) => {
    let f = 0;
    for (const ch of rankText) {
      if (/\d/.test(ch)) {
        f += Number(ch);
        continue;
      }
      const color = ch === ch.toUpperCase() ? "w" : "b";
      const square = `${FILES[f]}${8 - r}`;
      const [x, y] = coords(square, state.flipped);
      el("image", { href: `${PIECES}${color}${ch.toUpperCase()}.svg`, x, y, width: 1, height: 1, "data-square": square }, svg);
      f++;
    }
  });

  const occupied = new Set([...svg.querySelectorAll("image")].map((img) => img.getAttribute("data-square")));
  for (const target of state.targets ?? []) {
    const [x, y] = coords(target, state.flipped);
    if (occupied.has(target)) el("circle", { cx: x + 0.5, cy: y + 0.5, r: 0.44, class: "target-capture" }, svg);
    else el("circle", { cx: x + 0.5, cy: y + 0.5, r: 0.15, class: "target" }, svg);
  }

  for (const extra of state.extraArrows ?? []) {
    drawArrow(svg, extra.uci.slice(0, 2), extra.uci.slice(2, 4), state.flipped, extra.className);
  }
  if (state.arrow && state.arrow.length >= 4) {
    drawArrow(svg, state.arrow.slice(0, 2), state.arrow.slice(2, 4), state.flipped);
  }

  if (state.badge) {
    const [x, y] = coords(state.badge.square, state.flipped);
    const g = el("g", { class: "badge" }, svg);
    el("circle", { cx: x + 0.86, cy: y + 0.14, r: 0.19, fill: state.badge.color }, g);
    el("text", { x: x + 0.86, y: y + 0.2, "text-anchor": "middle" }, g).textContent = state.badge.symbol;
  }

  container.replaceChildren(svg);
}

function drawArrow(svg: SVGSVGElement, from: string, to: string, flipped: boolean, className = "arrow") {
  const [x1, y1] = coords(from, flipped).map((v) => v + 0.5);
  const [x2, y2] = coords(to, flipped).map((v) => v + 0.5);
  const dx = x2 - x1;
  const dy = y2 - y1;
  const length = Math.hypot(dx, dy);
  const ux = dx / length;
  const uy = dy / length;
  const head = 0.38;
  const width = 0.15;
  // Corpo e ponta num polígono só, para a transparência não sobrepor.
  const ex = x2 - ux * head;
  const ey = y2 - uy * head;
  const px = -uy;
  const py = ux;
  const sx = x1 + ux * 0.2;
  const sy = y1 + uy * 0.2;
  const points = [
    [sx + px * width / 2, sy + py * width / 2],
    [ex + px * width / 2, ey + py * width / 2],
    [ex + px * head / 1.6, ey + py * head / 1.6],
    [x2, y2],
    [ex - px * head / 1.6, ey - py * head / 1.6],
    [ex - px * width / 2, ey - py * width / 2],
    [sx - px * width / 2, sy - py * width / 2],
  ];
  el("polygon", { points: points.map((p) => p.join(",")).join(" "), class: className }, svg);
}

export interface BoardInput {
  /** Toque numa casa. Devolve true se a peça ali pode ser arrastada. */
  onDown(square: Square): boolean;
  /** Peça solta em outra casa depois de arrastada. */
  onDrop(from: Square, to: Square): void;
}

/**
 * Liga toque, clique e arrasto ao tabuleiro. Fica no contêiner, que não é
 * recriado a cada render (o SVG dentro dele é).
 */
export function attachBoardInput(container: HTMLElement, isFlipped: () => boolean, input: BoardInput) {
  let drag: { from: Square; image: SVGImageElement | null; startX: number; startY: number; moved: boolean } | null = null;

  const squareAt = (event: PointerEvent): Square | null => {
    const rect = container.getBoundingClientRect();
    const col = Math.floor(((event.clientX - rect.left) / rect.width) * 8);
    const row = Math.floor(((event.clientY - rect.top) / rect.height) * 8);
    if (col < 0 || col > 7 || row < 0 || row > 7) return null;
    const flipped = isFlipped();
    const file = flipped ? 7 - col : col;
    const rank = flipped ? row : 7 - row;
    return `${FILES[file]}${rank + 1}` as Square;
  };

  container.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    const square = squareAt(event);
    if (!square) return;
    event.preventDefault();
    if (!input.onDown(square)) return;
    const image = container.querySelector<SVGImageElement>(`image[data-square="${square}"]`);
    drag = { from: square, image, startX: event.clientX, startY: event.clientY, moved: false };
    container.setPointerCapture(event.pointerId);
  });

  container.addEventListener("pointermove", (event) => {
    if (!drag?.image) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (!drag.moved && Math.hypot(dx, dy) < 4) return;
    drag.moved = true;
    const unit = container.getBoundingClientRect().width / 8;
    drag.image.setAttribute("transform", `translate(${dx / unit} ${dy / unit})`);
    drag.image.classList.add("dragging");
    drag.image.parentNode?.appendChild(drag.image);
  });

  const finish = (event: PointerEvent) => {
    if (!drag) return;
    const current = drag;
    drag = null;
    current.image?.removeAttribute("transform");
    current.image?.classList.remove("dragging");
    if (!current.moved) return;
    const to = squareAt(event);
    if (to && to !== current.from) input.onDrop(current.from, to);
  };
  container.addEventListener("pointerup", finish);
  container.addEventListener("pointercancel", finish);
}
