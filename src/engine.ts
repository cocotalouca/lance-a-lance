// O Stockfish rodando no navegador, num Web Worker, falando UCI.
//
// O motor lite single-threaded roda em qualquer hospedagem estática (não precisa
// de SharedArrayBuffer nem de cabeçalhos especiais). Para aproveitar os núcleos
// do computador, o EnginePool abre vários motores e analisa posições diferentes
// da partida ao mesmo tempo: cada posição é uma busca independente.

/** Avaliação do ponto de vista das BRANCAS. */
export type Score = { cp: number } | { mate: number };

export interface EngineLine {
  score: Score;
  /** Lances em UCI. */
  pv: string[];
}

export interface PositionAnalysis {
  /** Linhas em ordem (MultiPV), já do ponto de vista das brancas. */
  lines: EngineLine[];
  depth: number;
}

export interface SearchLimits {
  depth: number;
  /** Teto de tempo por posição, para finais em que a profundidade dispara. */
  movetime: number;
  multipv: number;
}

// MARK: - Catálogo de motores

export type EngineFlavor = "lite" | "full";

export const ENGINES: Record<EngineFlavor, { label: string; detail: string; single: string; multi: string; megabytes: number }> = {
  lite: {
    label: "Stockfish 19 lite",
    detail: "rede pequena · 1,8 MB · rápido",
    single: "stockfish-19-lite-single.js",
    multi: "stockfish-19-lite.js",
    megabytes: 1.8,
  },
  full: {
    label: "Stockfish 19 completo",
    detail: "rede NNUE grande · 95 MB, baixados uma vez · o mais forte",
    single: "stockfish-19-single.js",
    multi: "stockfish-19.js",
    megabytes: 95,
  },
};

const ENGINE_DIR = `${import.meta.env.BASE_URL}engine/`;

/** Multithread precisa de SharedArrayBuffer, que só existe com isolamento de origem. */
export function multithreadAvailable(): boolean {
  return typeof SharedArrayBuffer !== "undefined" && (globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated === true;
}

function cores(): number {
  return navigator.hardwareConcurrency || 2;
}

/** Celular ou tablet: pouca memória por aba (o Safari derruba a aba que passa do limite). */
export function isMobile(): boolean {
  return /iPhone|iPad|iPod|Android/i.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent));
}

function deviceMemory(): number {
  return (navigator as { deviceMemory?: number }).deviceMemory ?? 8;
}

export interface WorkerSpec {
  url: string;
  threads: number;
  hash: number;
}

export interface PoolPlan {
  workers: WorkerSpec[];
  description: string;
}

/**
 * Como analisar a partida com cada motor.
 *
 * Lite: vários motores single-threaded, um por núcleo, cada um numa posição;
 * é o jeito mais rápido de analisar uma partida inteira.
 * Completo: a rede grande ocupa ~150 MB de memória por motor, então usa até
 * dois motores dividindo as threads (quando o navegador permite multithread)
 * ou dois single-threaded.
 */
export function poolPlan(flavor: EngineFlavor): PoolPlan {
  // Dois núcleos ficam livres: um para a página, outro para o navegador e o
  // sistema. Sem essa folga a tela engasga enquanto a análise roda.
  const spare = Math.max(1, cores() - 2);
  if (flavor === "lite") {
    const n = Math.min(6, spare);
    return {
      workers: Array.from({ length: n }, () => ({ url: ENGINE_DIR + ENGINES.lite.single, threads: 1, hash: 16 })),
      description: `${n} motor${n > 1 ? "es" : ""} em paralelo`,
    };
  }
  if (multithreadAvailable()) {
    // Buscas curtas paralelizam mal dentro de um motor: vale mais ter alguns
    // motores, cada um numa posição, com as threads divididas entre eles.
    const memory = deviceMemory();
    const n = Math.max(1, Math.min(memory > 4 && !isMobile() ? 2 : 1, spare));
    const threads = Math.max(1, Math.floor(spare / n));
    return {
      workers: Array.from({ length: n }, () => ({ url: ENGINE_DIR + ENGINES.full.multi, threads, hash: 64 })),
      description: n > 1 ? `${n} motores com ${threads} threads cada` : `1 motor com ${threads} threads`,
    };
  }
  const n = deviceMemory() <= 4 || isMobile() ? 1 : 2;
  return {
    workers: Array.from({ length: n }, () => ({ url: ENGINE_DIR + ENGINES.full.single, threads: 1, hash: 32 })),
    description: `${n} motor${n > 1 ? "es" : ""} em paralelo`,
  };
}

/** O motor ao vivo: um só, com metade dos núcleos quando há multithread. */
export function liveSpec(flavor: EngineFlavor): WorkerSpec {
  const engine = ENGINES[flavor];
  if (multithreadAvailable()) {
    return { url: ENGINE_DIR + engine.multi, threads: Math.max(1, Math.floor(cores() / 2)), hash: 64 };
  }
  return { url: ENGINE_DIR + engine.single, threads: 1, hash: 32 };
}

// MARK: - Download

const downloads = new Map<string, Promise<void>>();
/** Quem acompanha cada download: vários pedidos do mesmo arquivo dividem um só. */
const watchers = new Map<string, Set<(loaded: number, total: number) => void>>();

/**
 * Baixa o .wasm do motor antes de abrir os workers, para mostrar o progresso
 * (95 MB no completo). Com o service worker do site, o arquivo fica no cache e
 * as próximas visitas não baixam de novo.
 */
export function downloadEngine(spec: WorkerSpec, onProgress: (loaded: number, total: number) => void): Promise<void> {
  const wasm = spec.url.replace(/\.js$/, ".wasm");
  let listeners = watchers.get(wasm);
  if (!listeners) watchers.set(wasm, (listeners = new Set()));
  listeners.add(onProgress);
  let pending = downloads.get(wasm);
  if (!pending) {
    pending = (async () => {
      const cached = "caches" in globalThis ? await caches.match(wasm) : undefined;
      if (cached) return;
      const response = await fetch(wasm);
      if (!response.ok || !response.body) throw new Error(`motor indisponível (${response.status})`);
      // Com compressão, content-length é o tamanho comprimido e não serve de
      // total para os bytes já descomprimidos que o leitor entrega.
      const total = response.headers.get("content-encoding") ? 0 : Number(response.headers.get("content-length")) || 0;
      const reader = response.body.getReader();
      let loaded = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        loaded += value.byteLength;
        for (const listener of watchers.get(wasm) ?? []) listener(loaded, loaded > total ? 0 : total);
      }
      // O service worker grava no cache em paralelo; espera terminar para o
      // worker do motor não baixar tudo de novo.
      if ("caches" in globalThis && navigator.serviceWorker?.controller) {
        for (let i = 0; i < 50 && !(await caches.match(wasm)); i++) await new Promise((r) => setTimeout(r, 100));
      }
    })();
    downloads.set(wasm, pending);
    pending.catch(() => downloads.delete(wasm));
    void pending.finally(() => watchers.delete(wasm)).catch(() => undefined);
  }
  return pending;
}

export class EngineWorker {
  private worker: Worker;
  private listeners: ((line: string) => void)[] = [];
  private ready: Promise<void>;
  private multipv = 0;
  /** Uma busca por vez: a seguinte espera a anterior devolver o bestmove. */
  private busy: Promise<unknown> = Promise.resolve();

  constructor(private spec: WorkerSpec = liveSpec("lite")) {
    this.worker = new Worker(spec.url);
    this.worker.onmessage = (event: MessageEvent) => {
      const line = String(event.data);
      for (const listener of [...this.listeners]) listener(line);
    };
    this.ready = this.init();
  }

  private send(command: string) {
    this.worker.postMessage(command);
  }

  whenReady(): Promise<void> {
    return this.ready;
  }

  private waitFor(predicate: (line: string) => boolean, onLine?: (line: string) => void) {
    return new Promise<string>((resolve) => {
      const listener = (line: string) => {
        onLine?.(line);
        if (predicate(line)) {
          this.listeners = this.listeners.filter((l) => l !== listener);
          resolve(line);
        }
      };
      this.listeners.push(listener);
    });
  }

  private async init() {
    const uciok = this.waitFor((l) => l === "uciok");
    this.send("uci");
    await uciok;
    if (this.spec.threads > 1) this.send(`setoption name Threads value ${this.spec.threads}`);
    this.send(`setoption name Hash value ${this.spec.hash}`);
    const ready = this.waitFor((l) => l === "readyok");
    this.send("isready");
    await ready;
  }

  analyze(fen: string, limits: SearchLimits): Promise<PositionAnalysis> {
    const run = this.busy.then(() => this.search(fen, limits));
    this.busy = run.catch(() => undefined);
    return run;
  }

  private async search(fen: string, limits: SearchLimits): Promise<PositionAnalysis> {
    await this.ready;
    if (this.multipv !== limits.multipv) {
      this.send(`setoption name MultiPV value ${limits.multipv}`);
      this.multipv = limits.multipv;
    }
    const whiteToMove = fen.split(" ")[1] !== "b";
    const lines: (EngineLine & { depth: number })[] = [];
    let depth = 0;

    const done = this.waitFor(
      (l) => l.startsWith("bestmove"),
      (l) => {
        if (!l.startsWith("info ") || !l.includes(" pv ")) return;
        const parsed = parseInfo(l);
        if (!parsed) return;
        const score = whiteToMove ? parsed.score : negate(parsed.score);
        lines[parsed.multipv - 1] = { score, pv: parsed.pv, depth: parsed.depth };
        if (parsed.multipv === 1) depth = parsed.depth;
      },
    );
    this.send(`position fen ${fen}`);
    this.send(`go depth ${limits.depth} movetime ${limits.movetime}`);
    await done;
    // Linhas secundárias de uma profundidade antiga são descartadas: só valem
    // as que chegaram na mesma iteração da melhor.
    const current = lines.filter((l) => l && l.depth >= depth - 1);
    return { lines: current.map(({ score, pv }) => ({ score, pv })), depth };
  }

  stop() {
    this.send("stop");
  }

  terminate() {
    this.worker.terminate();
  }
}

function negate(score: Score): Score {
  return "cp" in score ? { cp: -score.cp } : { mate: -score.mate };
}

function parseInfo(line: string) {
  // Limites (lowerbound/upperbound) são avaliações provisórias: ignorar.
  if (line.includes("lowerbound") || line.includes("upperbound")) return null;
  const tokens = line.split(" ");
  let depth = 0;
  let multipv = 1;
  let score: Score | null = null;
  let pv: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token === "depth") depth = Number(tokens[++i]);
    else if (token === "multipv") multipv = Number(tokens[++i]);
    else if (token === "score") {
      const kind = tokens[++i];
      const value = Number(tokens[++i]);
      score = kind === "mate" ? { mate: value } : { cp: value };
    } else if (token === "pv") {
      pv = tokens.slice(i + 1);
      break;
    }
  }
  if (!score || pv.length === 0) return null;
  return { depth, multipv, score, pv };
}

/** Vários motores dividindo uma fila de posições. */
export class EnginePool {
  private workers: EngineWorker[] = [];
  private generation = 0;
  readonly plan: PoolPlan;

  constructor(readonly flavor: EngineFlavor = "lite") {
    this.plan = poolPlan(flavor);
  }

  get description() {
    return this.plan.description;
  }

  /** Baixa o motor (com progresso) antes de abrir os workers. */
  prepare(onProgress: (loaded: number, total: number) => void = () => {}) {
    return downloadEngine(this.plan.workers[0], onProgress);
  }

  /** Abre os motores (compilar o .wasm grande leva alguns segundos). */
  start(): Promise<void> {
    return this.ensureWorkers();
  }

  get started() {
    return this.workers.length === this.plan.workers.length && this.starting !== null;
  }

  /**
   * Abre os motores um de cada vez: compilar vários .wasm de 95 MB ao mesmo
   * tempo estoura a memória da aba no Chrome.
   */
  private starting: Promise<void> | null = null;

  private ensureWorkers(): Promise<void> {
    this.starting ??= (async () => {
      while (this.workers.length < this.plan.workers.length) {
        const worker = new EngineWorker(this.plan.workers[this.workers.length]);
        this.workers.push(worker);
        await worker.whenReady();
      }
    })();
    return this.starting;
  }

  /**
   * Analisa todas as posições, chamando `onResult` à medida que cada uma
   * termina. Cancelar (`cancel()`) interrompe as buscas e descarta a fila.
   */
  async analyzeAll(
    fens: string[],
    limits: SearchLimits,
    onResult: (index: number, analysis: PositionAnalysis) => void,
    skip: (index: number) => boolean = () => false,
  ): Promise<boolean> {
    const generation = ++this.generation;
    await this.ensureWorkers();
    // Cada motor fica com um trecho contínuo da partida e o percorre de trás
    // para frente: a posição seguinte, já analisada, está na tabela de
    // transposição quando o motor chega à anterior. Isso acelera a busca e deixa
    // as avaliações de lances vizinhos coerentes entre si. Quem termina antes
    // rouba a metade inicial do maior trecho que sobrou.
    const pending = fens.map((_, i) => i).filter((i) => !skip(i));
    const chunks: number[][] = [];
    const size = Math.ceil(pending.length / this.workers.length);
    for (let i = 0; i < pending.length; i += size) chunks.push(pending.slice(i, i + size));
    const take = (chunk: number[] | undefined): [number, number[] | undefined] => {
      let mine = chunk;
      if (!mine || mine.length === 0) {
        const biggest = chunks.reduce<number[] | undefined>((a, c) => (!a || c.length > a.length ? c : a), undefined);
        if (!biggest || biggest.length === 0) return [-1, undefined];
        if (biggest.length === 1) mine = biggest;
        else {
          mine = biggest.splice(0, Math.floor(biggest.length / 2));
          chunks.push(mine);
        }
      }
      return [mine.pop()!, mine];
    };
    await Promise.all(
      this.workers.map(async (worker, w) => {
        let chunk: number[] | undefined = chunks[w];
        for (let [index, c] = take(chunk); index !== -1; [index, c] = take(chunk)) {
          chunk = c;
          if (generation !== this.generation) return;
          const analysis = await worker.analyze(fens[index], limits);
          if (generation !== this.generation) return;
          onResult(index, analysis);
        }
      }),
    );
    return generation === this.generation;
  }

  cancel() {
    this.generation++;
    for (const worker of this.workers) worker.stop();
  }

  dispose() {
    this.cancel();
    for (const worker of this.workers) worker.terminate();
    this.workers = [];
    this.starting = null;
  }
}

// MARK: - Motor ao vivo

export interface LiveUpdate {
  fen: string;
  depth: number;
  lines: EngineLine[];
  done: boolean;
}

/**
 * Um motor só, analisando continuamente a posição que está na tela, com várias
 * linhas. Trocar de posição interrompe a busca anterior; as linhas que ainda
 * chegam dela (até o bestmove) são descartadas.
 */
export class LiveEngine {
  private worker: Worker | null = null;
  private stopsPending = 0;
  private searching = false;
  private fen = "";
  private lines: (EngineLine & { depth: number })[] = [];
  private depth = 0;
  private listener: ((update: LiveUpdate) => void) | null = null;

  private flavor: EngineFlavor = "lite";

  constructor(private multipv = 3, private maxDepth = 22) {}

  /** Troca de motor: o próximo `analyze` abre o novo. */
  setFlavor(flavor: EngineFlavor) {
    if (flavor === this.flavor) return;
    this.flavor = flavor;
    this.dispose();
  }

  private boot() {
    if (this.worker) return this.worker;
    const spec = liveSpec(this.flavor);
    const worker = new Worker(spec.url);
    worker.onmessage = (event: MessageEvent) => this.onLine(String(event.data));
    worker.postMessage("uci");
    if (spec.threads > 1) worker.postMessage(`setoption name Threads value ${spec.threads}`);
    worker.postMessage(`setoption name Hash value ${spec.hash}`);
    worker.postMessage(`setoption name MultiPV value ${this.multipv}`);
    worker.postMessage("isready");
    this.worker = worker;
    return worker;
  }

  private onLine(line: string) {
    if (line.startsWith("bestmove")) {
      if (this.stopsPending > 0) {
        this.stopsPending--;
        return;
      }
      this.searching = false;
      this.emit(true);
      return;
    }
    if (this.stopsPending > 0 || !line.startsWith("info ") || !line.includes(" pv ")) return;
    const parsed = parseInfo(line);
    if (!parsed) return;
    const whiteToMove = this.fen.split(" ")[1] !== "b";
    const score = whiteToMove ? parsed.score : negate(parsed.score);
    this.lines[parsed.multipv - 1] = { score, pv: parsed.pv, depth: parsed.depth };
    if (parsed.multipv === 1) this.depth = parsed.depth;
    if (parsed.multipv === Math.min(this.multipv, this.lines.length)) this.emit(false);
  }

  private emit(done: boolean) {
    const current = this.lines.filter((l) => l && l.depth >= this.depth - 1);
    this.listener?.({
      fen: this.fen,
      depth: this.depth,
      lines: current.map(({ score, pv }) => ({ score, pv })),
      done,
    });
  }

  analyze(fen: string, listener: (update: LiveUpdate) => void) {
    const worker = this.boot();
    this.listener = listener;
    if (this.searching) {
      worker.postMessage("stop");
      this.stopsPending++;
    }
    this.fen = fen;
    this.lines = [];
    this.depth = 0;
    worker.postMessage(`position fen ${fen}`);
    worker.postMessage(`go depth ${this.maxDepth}`);
    this.searching = true;
  }

  stop() {
    if (this.worker && this.searching) {
      this.worker.postMessage("stop");
      this.stopsPending++;
      this.searching = false;
    }
    this.listener = null;
  }

  dispose() {
    this.worker?.terminate();
    this.worker = null;
    this.searching = false;
    this.stopsPending = 0;
  }
}
