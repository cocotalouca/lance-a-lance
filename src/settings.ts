// Escolha do motor e da profundidade, usada na lista de partidas e na revisão.

import { ENGINES, isMobile, multithreadAvailable, type EngineFlavor } from "./engine";
import { h } from "./dom";
import { prefs } from "./store";

const DEPTHS: [number, string][] = [
  [12, "Rápida (prof. 12)"],
  [16, "Normal (prof. 16)"],
  [20, "Profunda (prof. 20)"],
  [24, "Máxima (prof. 24)"],
];

export function engineSettings(onChange: () => void): HTMLElement {
  const engine = h(
    "select",
    { "aria-label": "Motor" },
    ...(Object.keys(ENGINES) as EngineFlavor[]).map((key) => h("option", { value: key }, ENGINES[key].label)),
  );
  engine.value = prefs.engine;

  const depth = h("select", { "aria-label": "Profundidade" }, ...DEPTHS.map(([value, label]) => h("option", { value }, label)));
  depth.value = String(prefs.depth);

  const detail = h("p", { class: "muted small engine-detail" });
  const describe = () => {
    const info = ENGINES[prefs.engine];
    const threads = multithreadAvailable() ? "multithread ativo" : "multithread indisponível neste navegador";
    const warning = prefs.engine === "full" && isMobile() ? " · no celular, prefira o lite: o completo baixa 95 MB e pesa na memória" : "";
    detail.textContent = `${info.detail} · ${threads}${warning}`;
  };
  describe();

  engine.addEventListener("change", () => {
    prefs.engine = engine.value as EngineFlavor;
    describe();
    onChange();
  });
  depth.addEventListener("change", () => {
    prefs.depth = Number(depth.value);
    onChange();
  });

  return h(
    "div",
    { class: "engine-settings" },
    h("div", { class: "depth-row" }, h("span", { class: "muted" }, "Motor:"), engine, depth),
    detail,
  );
}
