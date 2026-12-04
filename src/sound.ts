// Sons dos lances, sintetizados na hora com a Web Audio API (nenhum arquivo de
// áudio): um toque seco para lance, mais grave para captura, dois toques para
// xeque e um acorde curto no fim da partida.

import { prefs } from "./store";

let ctx: AudioContext | null = null;

function audio(): AudioContext | null {
  if (!prefs.sound) return null;
  try {
    ctx ??= new AudioContext();
    if (ctx.state === "suspended") void ctx.resume();
    return ctx;
  } catch {
    return null;
  }
}

/** Um "toc" de madeira: ruído curto passado num filtro ressonante. */
function knock(ac: AudioContext, at: number, freq: number, gain: number, decay = 0.07) {
  const length = Math.floor(ac.sampleRate * (decay + 0.02));
  const buffer = ac.createBuffer(1, length, ac.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < length; i++) data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (ac.sampleRate * decay * 0.25));
  const source = ac.createBufferSource();
  source.buffer = buffer;
  const filter = ac.createBiquadFilter();
  filter.type = "bandpass";
  filter.frequency.value = freq;
  filter.Q.value = 6;
  const amp = ac.createGain();
  amp.gain.value = gain;
  source.connect(filter).connect(amp).connect(ac.destination);
  source.start(at);
}

function tone(ac: AudioContext, at: number, freq: number, length: number, gain = 0.12) {
  const osc = ac.createOscillator();
  osc.type = "sine";
  osc.frequency.value = freq;
  const amp = ac.createGain();
  amp.gain.setValueAtTime(0, at);
  amp.gain.linearRampToValueAtTime(gain, at + 0.01);
  amp.gain.exponentialRampToValueAtTime(0.0001, at + length);
  osc.connect(amp).connect(ac.destination);
  osc.start(at);
  osc.stop(at + length + 0.02);
}

export type MoveSound = "move" | "capture" | "check" | "castle" | "promote" | "end";

export function playSound(kind: MoveSound) {
  const ac = audio();
  if (!ac) return;
  const t = ac.currentTime;
  switch (kind) {
    case "move":
      knock(ac, t, 1500, 2.2);
      break;
    case "capture":
      knock(ac, t, 900, 3.2, 0.09);
      knock(ac, t + 0.012, 2200, 1.2);
      break;
    case "castle":
      knock(ac, t, 1500, 2);
      knock(ac, t + 0.09, 1300, 2);
      break;
    case "check":
      knock(ac, t, 1500, 2);
      tone(ac, t + 0.02, 880, 0.18, 0.08);
      break;
    case "promote":
      knock(ac, t, 1500, 2);
      tone(ac, t + 0.03, 1046, 0.2, 0.08);
      break;
    case "end":
      tone(ac, t, 523, 0.35, 0.1);
      tone(ac, t + 0.12, 659, 0.35, 0.1);
      tone(ac, t + 0.24, 784, 0.5, 0.1);
      break;
  }
}

/** O som certo para um lance a partir do SAN. */
export function soundForSan(san: string, gameOver = false): MoveSound {
  if (gameOver || san.includes("#")) return "end";
  if (san.includes("+")) return "check";
  if (san.startsWith("O-O")) return "castle";
  if (san.includes("=")) return "promote";
  if (san.includes("x")) return "capture";
  return "move";
}
