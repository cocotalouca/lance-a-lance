// O gráfico de avaliação da partida: a área branca é a chance das brancas, a
// escura a das pretas. Pontos marcam erros; clicar leva ao lance.

const SVG_NS = "http://www.w3.org/2000/svg";

export interface GraphPoint {
  /** Chance de vitória das brancas, 0 a 1; null enquanto não analisada. */
  white: number | null;
  marker?: string;
}

export function renderGraph(
  container: HTMLElement,
  points: GraphPoint[],
  current: number,
  onSeek: (index: number) => void,
) {
  const width = 600;
  const height = 120;
  const n = Math.max(points.length - 1, 1);
  const x = (i: number) => (i / n) * width;
  const y = (v: number) => height - v * height;

  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  svg.setAttribute("preserveAspectRatio", "none");
  svg.setAttribute("class", "graph");

  const bg = document.createElementNS(SVG_NS, "rect");
  bg.setAttribute("width", String(width));
  bg.setAttribute("height", String(height));
  bg.setAttribute("class", "graph-black");
  svg.appendChild(bg);

  // Área das brancas, só até onde a análise já chegou.
  let path = `M0,${height}`;
  let last = 0;
  points.forEach((p, i) => {
    if (p.white === null) return;
    path += ` L${x(i)},${y(p.white)}`;
    last = i;
  });
  path += ` L${x(last)},${height} Z`;
  const area = document.createElementNS(SVG_NS, "path");
  area.setAttribute("d", path);
  area.setAttribute("class", "graph-white");
  svg.appendChild(area);

  const mid = document.createElementNS(SVG_NS, "line");
  mid.setAttribute("x1", "0");
  mid.setAttribute("x2", String(width));
  mid.setAttribute("y1", String(height / 2));
  mid.setAttribute("y2", String(height / 2));
  mid.setAttribute("class", "graph-mid");
  svg.appendChild(mid);

  const cursor = document.createElementNS(SVG_NS, "line");
  cursor.setAttribute("x1", String(x(current)));
  cursor.setAttribute("x2", String(x(current)));
  cursor.setAttribute("y1", "0");
  cursor.setAttribute("y2", String(height));
  cursor.setAttribute("class", "graph-cursor");
  svg.appendChild(cursor);

  points.forEach((p, i) => {
    if (!p.marker || p.white === null) return;
    const dot = document.createElementNS(SVG_NS, "circle");
    dot.setAttribute("cx", String(x(i)));
    dot.setAttribute("cy", String(y(p.white)));
    dot.setAttribute("r", "4.5");
    dot.setAttribute("fill", p.marker);
    dot.setAttribute("class", "graph-dot");
    svg.appendChild(dot);
  });

  svg.addEventListener("click", (event) => {
    const rect = svg.getBoundingClientRect();
    const ratio = (event.clientX - rect.left) / rect.width;
    onSeek(Math.max(0, Math.min(points.length - 1, Math.round(ratio * n))));
  });

  container.replaceChildren(svg);
}
