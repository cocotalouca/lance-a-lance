// O gráfico de avaliação da partida: a área branca é a chance das brancas, a
// escura a das pretas. Pontos marcam os lances notáveis; clicar leva ao lance.
// O gráfico só é redesenhado quando a análise muda; andar pela partida move
// apenas o cursor.

const SVG_NS = "http://www.w3.org/2000/svg";

export interface GraphPoint {
  /** Chance de vitória das brancas, 0 a 1; null enquanto não analisada. */
  white: number | null;
  marker?: string;
}

function svgEl<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  return node;
}

export class EvalGraph {
  readonly el: HTMLDivElement;
  private svg: SVGSVGElement;
  private cursor: SVGLineElement;
  private hover: SVGLineElement;
  private count = 1;
  private width = 600;
  private height = 100;

  constructor(onSeek: (index: number) => void) {
    this.el = document.createElement("div");
    this.el.className = "graph";
    this.svg = svgEl("svg", { viewBox: `0 0 ${this.width} ${this.height}`, preserveAspectRatio: "none" });
    this.cursor = svgEl("line", { y1: 0, y2: this.height, class: "graph-cursor" });
    this.hover = svgEl("line", { y1: 0, y2: this.height, class: "graph-hover" });
    this.el.append(this.svg);
    const indexAt = (event: MouseEvent) => {
      const rect = this.svg.getBoundingClientRect();
      const ratio = (event.clientX - rect.left) / rect.width;
      return Math.max(0, Math.min(this.count, Math.round(ratio * this.count)));
    };
    this.svg.addEventListener("click", (event) => onSeek(indexAt(event)));
    this.svg.addEventListener("mousemove", (event) => {
      const x = (indexAt(event) / this.count) * this.width;
      this.hover.setAttribute("x1", String(x));
      this.hover.setAttribute("x2", String(x));
      this.hover.style.display = "";
    });
    this.svg.addEventListener("mouseleave", () => (this.hover.style.display = "none"));
  }

  setPoints(points: GraphPoint[]) {
    const { width, height } = this;
    this.count = Math.max(points.length - 1, 1);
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

    const children: SVGElement[] = [
      svgEl("rect", { width, height, class: "graph-black" }),
      svgEl("path", { d: path, class: "graph-white" }),
      svgEl("line", { x1: 0, x2: width, y1: height / 2, y2: height / 2, class: "graph-mid" }),
      this.hover,
      this.cursor,
    ];
    // Os pontos ficam em HTML: no SVG esticado eles virariam elipses.
    const dots: HTMLElement[] = [];
    points.forEach((p, i) => {
      if (!p.marker || p.white === null) return;
      const dot = document.createElement("span");
      dot.className = "graph-dot";
      dot.style.left = `${(x(i) / width) * 100}%`;
      dot.style.top = `${(y(p.white) / height) * 100}%`;
      dot.style.background = p.marker;
      dots.push(dot);
    });
    this.hover.style.display = "none";
    this.svg.replaceChildren(...children);
    this.el.replaceChildren(this.svg, ...dots);
  }

  setCursor(index: number) {
    const x = String((index / this.count) * this.width);
    this.cursor.setAttribute("x1", x);
    this.cursor.setAttribute("x2", x);
  }
}
