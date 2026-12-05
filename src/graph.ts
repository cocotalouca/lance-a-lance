// A linha do tempo da partida.
//   EvalGraph: área branca = chance das brancas; faixas com as fases (abertura,
//              meio-jogo, final); selos nos lances notáveis; ao passar o mouse,
//              o lance, o julgamento e a avaliação; clicar leva ao lance.
//   TimeChart: quanto tempo cada lance levou (brancas para cima, pretas para
//              baixo), a partir dos relógios do PGN.
// Os dois só se redesenham quando a análise muda; andar pela partida move
// apenas o cursor.

import type { Classification } from "./analysis";
import { classIcon } from "./icons";

const SVG_NS = "http://www.w3.org/2000/svg";

export interface GraphPoint {
  /** Chance de vitória das brancas, 0 a 1; null enquanto não analisada. */
  white: number | null;
  /** Selo do lance que levou a esta posição, nos lances notáveis. */
  icon?: Classification;
}

export interface GraphExtras {
  /** Onde cada fase começa (índice de posição) e o nome dela. */
  phases?: { index: number; label: string }[];
  /** Texto do balão ao passar o mouse sobre a posição `index`. */
  tooltip?: (index: number) => string;
}

function svgEl<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  return node;
}

/** Índice (0..count) sob o ponteiro, e o x em % da largura. */
function pointer(el: Element, event: MouseEvent, count: number) {
  const rect = el.getBoundingClientRect();
  const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
  const index = Math.round(ratio * count);
  return { index, percent: (index / count) * 100 };
}

export class EvalGraph {
  readonly el: HTMLDivElement;
  private svg: SVGSVGElement;
  private cursor: HTMLDivElement;
  private hover: HTMLDivElement;
  private tip: HTMLDivElement;
  private overlay: HTMLDivElement;
  private count = 1;
  private tooltip?: (index: number) => string;
  private readonly width = 600;
  private readonly height = 100;

  constructor(onSeek: (index: number) => void) {
    this.el = document.createElement("div");
    this.el.className = "graph";
    this.svg = svgEl("svg", { viewBox: `0 0 ${this.width} ${this.height}`, preserveAspectRatio: "none" });
    this.overlay = document.createElement("div");
    this.overlay.className = "graph-overlay";
    this.cursor = document.createElement("div");
    this.cursor.className = "graph-cursor";
    this.hover = document.createElement("div");
    this.hover.className = "graph-hover";
    this.tip = document.createElement("div");
    this.tip.className = "graph-tip";
    this.hover.hidden = this.tip.hidden = true;
    this.el.append(this.svg, this.overlay, this.cursor, this.hover, this.tip);

    this.el.addEventListener("click", (event) => onSeek(pointer(this.el, event, this.count).index));
    this.el.addEventListener("mousemove", (event) => {
      const { index, percent } = pointer(this.el, event, this.count);
      this.hover.hidden = false;
      this.hover.style.left = `${percent}%`;
      const text = this.tooltip?.(index);
      this.tip.hidden = !text;
      if (text) {
        this.tip.textContent = text;
        this.tip.style.left = `${Math.max(12, Math.min(88, percent))}%`;
      }
    });
    this.el.addEventListener("mouseleave", () => (this.hover.hidden = this.tip.hidden = true));
  }

  setPoints(points: GraphPoint[], extras: GraphExtras = {}) {
    const { width, height } = this;
    this.count = Math.max(points.length - 1, 1);
    this.tooltip = extras.tooltip;
    const x = (i: number) => (i / this.count) * width;
    const y = (v: number) => height - (0.04 + v * 0.92) * height;

    let path = `M0,${height}`;
    let last = 0;
    points.forEach((p, i) => {
      if (p.white === null) return;
      path += ` L${x(i).toFixed(1)},${y(p.white).toFixed(1)}`;
      last = i;
    });
    path += ` L${x(last).toFixed(1)},${height} Z`;

    this.svg.replaceChildren(
      svgEl("rect", { width, height, class: "graph-black" }),
      svgEl("path", { d: path, class: "graph-white" }),
      svgEl("line", { x1: 0, x2: width, y1: height / 2, y2: height / 2, class: "graph-mid" }),
    );

    // Fases, selos: em HTML por cima (no SVG esticado eles se deformariam).
    const overlay: HTMLElement[] = [];
    for (const phase of extras.phases ?? []) {
      const band = document.createElement("div");
      band.className = `graph-phase ${phase.index === 0 ? "first" : ""}`;
      band.style.left = `${(phase.index / this.count) * 100}%`;
      const label = document.createElement("span");
      label.textContent = phase.label;
      band.append(label);
      overlay.push(band);
    }
    points.forEach((p, i) => {
      if (!p.icon || p.white === null) return;
      const mark = document.createElement("div");
      mark.className = "graph-icon";
      mark.style.left = `${(x(i) / width) * 100}%`;
      mark.style.top = `${(y(p.white) / height) * 100}%`;
      mark.append(classIcon(p.icon, 15));
      overlay.push(mark);
    });
    this.overlay.replaceChildren(...overlay);
  }

  setCursor(index: number) {
    this.cursor.style.left = `${(index / this.count) * 100}%`;
  }
}

/** Segundos de "0:02:58.6". */
export function clockSeconds(clock: string): number {
  const parts = clock.split(":").map(Number);
  return parts.reduce((total, part) => total * 60 + part, 0);
}

export class TimeChart {
  readonly el: HTMLDivElement;
  private bars: HTMLDivElement;
  private cursor: HTMLDivElement;
  private tip: HTMLDivElement;
  private count = 1;
  private labels: string[] = [];

  constructor(onSeek: (index: number) => void) {
    this.el = document.createElement("div");
    this.el.className = "time-chart";
    this.bars = document.createElement("div");
    this.bars.className = "time-bars";
    this.cursor = document.createElement("div");
    this.cursor.className = "graph-cursor";
    this.tip = document.createElement("div");
    this.tip.className = "graph-tip";
    this.tip.hidden = true;
    this.el.append(this.bars, this.cursor, this.tip);

    const plyAt = (event: MouseEvent) => {
      const rect = this.el.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(0.9999, (event.clientX - rect.left) / rect.width));
      return Math.floor(ratio * this.count);
    };
    this.el.addEventListener("click", (event) => onSeek(plyAt(event) + 1));
    this.el.addEventListener("mousemove", (event) => {
      const ply = plyAt(event);
      const text = this.labels[ply];
      this.tip.hidden = !text;
      if (text) {
        this.tip.textContent = text;
        this.tip.style.left = `${Math.max(12, Math.min(88, ((ply + 0.5) / this.count) * 100))}%`;
      }
    });
    this.el.addEventListener("mouseleave", () => (this.tip.hidden = true));
  }

  /** `spent[i]`: segundos do lance i (null sem relógio); `colors[i]`: quem jogou. */
  set(spent: (number | null)[], colors: ("w" | "b")[], labels: string[]) {
    this.count = Math.max(1, spent.length);
    this.labels = labels;
    // Escala pelo percentil 95, para um lance muito longo não achatar o resto.
    const sorted = spent.filter((s): s is number => s !== null).sort((a, b) => a - b);
    const top = Math.max(1, sorted[Math.floor(sorted.length * 0.95)] ?? 1);
    const out: HTMLElement[] = [];
    spent.forEach((s, i) => {
      const bar = document.createElement("div");
      bar.className = `time-bar ${colors[i]}`;
      bar.style.left = `${(i / this.count) * 100}%`;
      bar.style.width = `${Math.max(0.6, (1 / this.count) * 100 * 0.8)}%`;
      bar.style.height = `${Math.min(1, (s ?? 0) / top) * 50}%`;
      out.push(bar);
    });
    this.bars.replaceChildren(...out);
  }

  /** Cursor no lance que levou à posição `index`. */
  setCursor(index: number) {
    this.cursor.hidden = index === 0;
    this.cursor.style.left = `${((index - 0.5) / this.count) * 100}%`;
  }
}
