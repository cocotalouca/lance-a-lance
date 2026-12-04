// O tabuleiro: casas em CSS, peças em <div> posicionadas por transform (assim
// elas deslizam de uma casa para outra), destaques, setas em SVG por cima e o
// selo do julgamento no canto da casa de destino.
//
// O tabuleiro não é recriado a cada lance: `set()` compara a posição nova com a
// que está na tela e só move, cria ou tira as peças que mudaram.

import type { Square } from "chess.js";
import type { Classification } from "./analysis";
import { CLASSIFICATION_INFO } from "./analysis";
import { classIcon } from "./icons";

const FILES = "abcdefgh";
const PIECES = `${import.meta.env.BASE_URL}pieces/`;
const SVG_NS = "http://www.w3.org/2000/svg";

export interface Arrow {
  uci: string;
  kind: "best" | "engine" | "alt";
}

export interface BoardState {
  fen: string;
  flipped: boolean;
  lastMove?: { from: Square; to: Square };
  /** Julgamento do último lance: pinta as casas dele e põe o selo. */
  classification?: Classification;
  arrows?: Arrow[];
  selected?: Square;
  targets?: Square[];
  /** Desliza as peças (false ao virar o tabuleiro ou abrir a tela). */
  animate?: boolean;
}

export interface BoardInput {
  /** Toque numa casa. Devolve true se a peça ali pode ser arrastada. */
  onDown(square: Square): boolean;
  /** Peça solta em outra casa depois de arrastada. */
  onDrop(from: Square, to: Square): void;
}

interface PieceEl {
  el: HTMLDivElement;
  code: string;
  square: Square;
}

function xy(square: string, flipped: boolean): [number, number] {
  const file = FILES.indexOf(square[0]);
  const rank = Number(square[1]) - 1;
  return flipped ? [7 - file, rank] : [file, 7 - rank];
}

function place(el: HTMLElement, square: string, flipped: boolean) {
  const [x, y] = xy(square, flipped);
  el.style.transform = `translate(${x * 100}%, ${y * 100}%)`;
}

function parsePlacement(fen: string): Map<Square, string> {
  const map = new Map<Square, string>();
  fen
    .split(" ")[0]
    .split("/")
    .forEach((row, r) => {
      let f = 0;
      for (const ch of row) {
        if (/\d/.test(ch)) {
          f += Number(ch);
          continue;
        }
        const color = ch === ch.toUpperCase() ? "w" : "b";
        map.set(`${FILES[f]}${8 - r}` as Square, color + ch.toUpperCase());
        f++;
      }
    });
  return map;
}

export function pieceUrl(code: string) {
  return `${PIECES}${code}.svg`;
}

export class Board {
  readonly el: HTMLDivElement;
  private coords: HTMLDivElement;
  private highlights: HTMLDivElement;
  private pieceLayer: HTMLDivElement;
  private overlay: SVGSVGElement;
  private badge: HTMLDivElement;
  private pieces: PieceEl[] = [];
  private flipped: boolean | null = null;
  private drag: { piece: PieceEl; startX: number; startY: number; moved: boolean } | null = null;

  constructor(input: BoardInput) {
    this.el = document.createElement("div");
    this.el.className = "board";
    this.coords = layer("coords");
    this.highlights = layer("highlights");
    this.pieceLayer = layer("pieces");
    this.overlay = document.createElementNS(SVG_NS, "svg");
    this.overlay.setAttribute("viewBox", "0 0 8 8");
    this.overlay.setAttribute("class", "arrows");
    this.badge = layer("badge");
    this.badge.hidden = true;
    this.el.append(this.coords, this.highlights, this.pieceLayer, this.overlay, this.badge);
    this.attachInput(input);
  }

  set(state: BoardState) {
    const flipChanged = this.flipped !== state.flipped;
    const animate = state.animate !== false && !flipChanged && this.flipped !== null;
    this.el.classList.toggle("no-anim", !animate);
    if (flipChanged) {
      this.flipped = state.flipped;
      this.drawCoords();
    }
    this.drawPieces(state.fen, state.flipped, flipChanged);
    this.drawHighlights(state);
    this.drawArrows(state.arrows ?? [], state.flipped);
    this.drawBadge(state);
  }

  private drawCoords() {
    const flipped = !!this.flipped;
    const out: HTMLElement[] = [];
    for (let i = 0; i < 8; i++) {
      const rank = flipped ? i + 1 : 8 - i;
      const file = flipped ? FILES[7 - i] : FILES[i];
      const r = document.createElement("span");
      r.className = `coord rank ${i % 2 === 0 ? "on-light" : "on-dark"}`;
      r.style.top = `${i * 12.5}%`;
      r.textContent = String(rank);
      const f = document.createElement("span");
      f.className = `coord file ${i % 2 === 0 ? "on-dark" : "on-light"}`;
      f.style.left = `${i * 12.5}%`;
      f.textContent = file;
      out.push(r, f);
    }
    this.coords.replaceChildren(...out);
  }

  private drawPieces(fen: string, flipped: boolean, reposition: boolean) {
    const wanted = parsePlacement(fen);
    const kept: PieceEl[] = [];
    let spare: PieceEl[] = [];
    // Peças que ficaram onde estavam.
    for (const piece of this.pieces) {
      if (wanted.get(piece.square) === piece.code) {
        kept.push(piece);
        wanted.delete(piece.square);
      } else spare.push(piece);
    }
    // As que mudaram de casa: a mais próxima do mesmo tipo desliza até lá.
    for (const [square, code] of [...wanted]) {
      const [tx, ty] = xy(square, false);
      let best: PieceEl | null = null;
      let bestDistance = Infinity;
      for (const piece of spare) {
        if (piece.code !== code) continue;
        const [x, y] = xy(piece.square, false);
        const distance = Math.hypot(x - tx, y - ty);
        if (distance < bestDistance) {
          best = piece;
          bestDistance = distance;
        }
      }
      if (!best) continue;
      spare = spare.filter((p) => p !== best);
      best.square = square;
      best.el.dataset.square = square;
      place(best.el, square, flipped);
      kept.push(best);
      wanted.delete(square);
    }
    // Capturadas somem; as que não vieram de lugar nenhum (promoção, salto de posição) aparecem.
    for (const piece of spare) piece.el.remove();
    for (const [square, code] of wanted) {
      const el = document.createElement("div");
      el.className = "piece";
      el.style.backgroundImage = `url("${pieceUrl(code)}")`;
      el.dataset.square = square;
      place(el, square, flipped);
      this.pieceLayer.append(el);
      kept.push({ el, code, square });
    }
    if (reposition) for (const piece of kept) place(piece.el, piece.square, flipped);
    this.pieces = kept;
  }

  private drawHighlights(state: BoardState) {
    const out: HTMLElement[] = [];
    const square = (sq: Square, className: string, color?: string) => {
      const el = document.createElement("div");
      el.className = `hl ${className}`;
      if (color) el.style.background = color;
      place(el, sq, state.flipped);
      out.push(el);
    };
    if (state.lastMove) {
      const color = state.classification ? hexAlpha(CLASSIFICATION_INFO[state.classification].color, 0.5) : undefined;
      square(state.lastMove.from, "last", color);
      square(state.lastMove.to, "last", color);
    }
    if (state.selected) square(state.selected, "selected");
    const occupied = new Set(this.pieces.map((p) => p.square));
    for (const target of state.targets ?? []) square(target, occupied.has(target) ? "target capture" : "target");
    this.highlights.replaceChildren(...out);
  }

  private drawArrows(arrows: Arrow[], flipped: boolean) {
    this.overlay.replaceChildren(...arrows.filter((a) => a.uci.length >= 4).map((a) => arrow(a, flipped)));
  }

  private drawBadge(state: BoardState) {
    if (!state.classification || !state.lastMove) {
      this.badge.hidden = true;
      return;
    }
    const [x, y] = xy(state.lastMove.to, state.flipped);
    this.badge.hidden = false;
    this.badge.style.left = `${(x + 1) * 12.5}%`;
    this.badge.style.top = `${y * 12.5}%`;
    this.badge.replaceChildren(classIcon(state.classification, 26));
  }

  // MARK: Toque, clique e arrasto

  private squareAt(event: PointerEvent): Square | null {
    const rect = this.el.getBoundingClientRect();
    const col = Math.floor(((event.clientX - rect.left) / rect.width) * 8);
    const row = Math.floor(((event.clientY - rect.top) / rect.height) * 8);
    if (col < 0 || col > 7 || row < 0 || row > 7) return null;
    const file = this.flipped ? 7 - col : col;
    const rank = this.flipped ? row : 7 - row;
    return `${FILES[file]}${rank + 1}` as Square;
  }

  private attachInput(input: BoardInput) {
    const el = this.el;
    el.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      const square = this.squareAt(event);
      if (!square) return;
      event.preventDefault();
      if (!input.onDown(square)) return;
      const piece = this.pieces.find((p) => p.square === square);
      if (!piece) return;
      this.drag = { piece, startX: event.clientX, startY: event.clientY, moved: false };
      el.setPointerCapture(event.pointerId);
    });
    el.addEventListener("pointermove", (event) => {
      const drag = this.drag;
      if (!drag) return;
      const dx = event.clientX - drag.startX;
      const dy = event.clientY - drag.startY;
      if (!drag.moved && Math.hypot(dx, dy) < 4) return;
      drag.moved = true;
      const [x, y] = xy(drag.piece.square, !!this.flipped);
      drag.piece.el.classList.add("dragging");
      drag.piece.el.style.transform = `translate(calc(${x * 100}% + ${dx}px), calc(${y * 100}% + ${dy}px))`;
    });
    const finish = (event: PointerEvent) => {
      const drag = this.drag;
      if (!drag) return;
      this.drag = null;
      drag.piece.el.classList.remove("dragging");
      if (!drag.moved) return;
      const to = this.squareAt(event);
      // Volta para a casa sem deslizar; se o lance valer, set() a leva ao destino.
      this.el.classList.add("no-anim");
      place(drag.piece.el, drag.piece.square, !!this.flipped);
      if (to && to !== drag.piece.square) input.onDrop(drag.piece.square, to);
    };
    el.addEventListener("pointerup", finish);
    el.addEventListener("pointercancel", finish);
  }
}

function layer(className: string) {
  const el = document.createElement("div");
  el.className = className;
  return el;
}

function hexAlpha(hex: string, alpha: number) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

/** Seta reta, ou em L para o cavalo, com a ponta no centro da casa de destino. */
function arrow(a: Arrow, flipped: boolean): SVGGElement {
  const [fx, fy] = xy(a.uci.slice(0, 2), flipped).map((v) => v + 0.5);
  const [tx, ty] = xy(a.uci.slice(2, 4), flipped).map((v) => v + 0.5);
  const dx = tx - fx;
  const dy = ty - fy;
  const knight = (Math.abs(dx) === 1 && Math.abs(dy) === 2) || (Math.abs(dx) === 2 && Math.abs(dy) === 1);
  const points: [number, number][] = [[fx, fy]];
  if (knight) {
    if (Math.abs(dy) === 2) points.push([fx, ty]);
    else points.push([tx, fy]);
  }
  points.push([tx, ty]);
  // Encurta o fim para a ponta caber, e o começo para não cobrir a peça toda.
  const head = 0.42;
  const [px, py] = points[points.length - 2];
  const len = Math.hypot(tx - px, ty - py);
  const ux = (tx - px) / len;
  const uy = (ty - py) / len;
  const end: [number, number] = [tx - ux * head, ty - uy * head];
  const [sx, sy] = points[0];
  const [nx, ny] = points[1];
  const slen = Math.hypot(nx - sx, ny - sy);
  const start: [number, number] = [sx + ((nx - sx) / slen) * 0.22, sy + ((ny - sy) / slen) * 0.22];
  const body = [start, ...points.slice(1, -1), end];

  const g = document.createElementNS(SVG_NS, "g");
  g.setAttribute("class", `arrow ${a.kind}`);
  const path = document.createElementNS(SVG_NS, "polyline");
  path.setAttribute("points", body.map((p) => p.join(",")).join(" "));
  path.setAttribute("fill", "none");
  path.setAttribute("stroke-width", "0.2");
  path.setAttribute("stroke-linejoin", "miter");
  const ox = -uy;
  const oy = ux;
  const w = 0.24;
  const tip = document.createElementNS(SVG_NS, "polygon");
  tip.setAttribute(
    "points",
    [
      [end[0] + ox * w, end[1] + oy * w],
      [tx, ty],
      [end[0] - ox * w, end[1] - oy * w],
    ]
      .map((p) => p.join(","))
      .join(" "),
  );
  g.append(path, tip);
  return g;
}
