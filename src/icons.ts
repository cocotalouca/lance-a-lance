// Ícones desenhados aqui mesmo, em SVG: os selos de julgamento dos lances e os
// ícones da interface. Nada copiado de outro site.

import { CLASSIFICATION_INFO, type Classification } from "./analysis";

const GLYPH: Record<Classification, string> = {
  brilliant: text("!!", 11.5),
  great: text("!", 14),
  best: `<path d="M12 4.6l2.2 4.6 5 .7-3.6 3.5.9 5-4.5-2.4-4.5 2.4.9-5L4.8 9.9l5-.7z" fill="#fff"/>`,
  excellent: `<path d="M7 12.4l3.2 3.2L17.2 8.6" fill="none" stroke="#fff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>`,
  good: `<path d="M7.6 12.4l3 3 6-6" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>`,
  book: `<path d="M6 7.5c2-.8 4-.6 6 .8 2-1.4 4-1.6 6-.8v9c-2-.8-4-.6-6 .8-2-1.4-4-1.6-6-.8z" fill="#fff"/><path d="M12 8.3v9" stroke="currentColor" stroke-width="1.1"/>`,
  forced: `<path d="M6.5 12h9M12.5 8l4 4-4 4" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>`,
  inaccuracy: text("?!", 11.5),
  mistake: text("?", 14),
  miss: `<path d="M8 8l8 8M16 8l-8 8" stroke="#fff" stroke-width="2.6" stroke-linecap="round"/>`,
  blunder: text("??", 11.5),
};

function text(value: string, size: number) {
  return `<text x="12" y="${12 + size * 0.36}" text-anchor="middle" font-size="${size}" font-weight="800" fill="#fff" font-family="system-ui, sans-serif">${value}</text>`;
}

/** O selo de um julgamento: círculo colorido com o símbolo. */
export function classIcon(c: Classification, size = 18): SVGSVGElement {
  const info = CLASSIFICATION_INFO[c];
  const template = document.createElement("template");
  template.innerHTML = `<svg class="cls-icon" viewBox="0 0 24 24" width="${size}" height="${size}" style="color:${info.color}" aria-label="${info.label}" role="img"><circle cx="12" cy="12" r="11" fill="${info.color}"/>${GLYPH[c]}</svg>`;
  return template.content.firstElementChild as SVGSVGElement;
}

const UI: Record<string, string> = {
  first: `<path d="M6 6h2.6v12H6zM18.5 6l-8.5 6 8.5 6z"/>`,
  prev: `<path d="M16 5l-9 7 9 7z"/>`,
  next: `<path d="M8 5l9 7-9 7z"/>`,
  last: `<path d="M15.4 6H18v12h-2.6zM5.5 6l8.5 6-8.5 6z"/>`,
  flip: `<path d="M8 4v13M4.5 13.5L8 17l3.5-3.5M16 20V7M12.5 10.5L16 7l3.5 3.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`,
  gear: `<path d="M12 8.6a3.4 3.4 0 100 6.8 3.4 3.4 0 000-6.8zm8.3 4.6l1.7 1.3-2 3.4-2-.8a7.7 7.7 0 01-1.8 1l-.3 2.1h-3.9l-.3-2.1a7.7 7.7 0 01-1.8-1l-2 .8-2-3.4 1.7-1.3a7.6 7.6 0 010-2.1L2 9.8l2-3.4 2 .8a7.7 7.7 0 011.8-1L8.1 4h3.9l.3 2.1a7.7 7.7 0 011.8 1l2-.8 2 3.4-1.7 1.3a7.6 7.6 0 010 2.2z"/>`,
  star: `<path d="M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1 5.8L12 16.8l-5.2 2.8 1-5.8-4.3-4.1 5.9-.8z"/>`,
  back: `<path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>`,
  retry: `<path d="M5 12a7 7 0 1 0 2.1-5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/><path d="M4 4.5v4.5h4.5z"/>`,
  bulb: `<path d="M12 3a6 6 0 00-3.5 10.9V16h7v-2.1A6 6 0 0012 3zM9 18h6v1.5a1.5 1.5 0 01-1.5 1.5h-3A1.5 1.5 0 019 19.5z"/>`,
  sound: `<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M15.5 8.5a5 5 0 010 7M18 6a8.5 8.5 0 010 12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>`,
  mute: `<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M15.5 9.5l5 5M20.5 9.5l-5 5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>`,
  key: `<path d="M12 2.5l2.4 6.3 6.6.3-5.2 4.2 1.8 6.4L12 16l-5.6 3.7 1.8-6.4L3 9.1l6.6-.3z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>`,
  download: `<path d="M12 4v11M7.5 10.5L12 15l4.5-4.5M5 19.5h14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>`,
};

export function uiIcon(name: keyof typeof UI | string, size = 20): SVGSVGElement {
  const template = document.createElement("template");
  template.innerHTML = `<svg class="ui-icon" viewBox="0 0 24 24" width="${size}" height="${size}" fill="currentColor" aria-hidden="true">${UI[name] ?? ""}</svg>`;
  return template.content.firstElementChild as SVGSVGElement;
}
