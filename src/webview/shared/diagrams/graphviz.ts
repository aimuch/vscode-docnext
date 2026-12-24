// Graphviz (DOT) through the WebAssembly build in @viz-js/viz, laid out in a Web Worker so a
// large graph never freezes the page. The worker (and the ~2 MB engine with it) is shut down
// after a while without diagrams; where no worker can be started it runs in the page.
import { config } from '../api';
import { layoutGraphviz, type GraphvizResult } from './graphvizLayout';
import type { GraphvizReply } from './graphvizWorker';
import type { DiagramOptions, EngineResult } from './types';

/** An idle worker is stopped after this long, releasing the engine's memory. */
const IDLE_MS = 60_000;

let worker: Promise<Worker | undefined> | undefined;
let idleTimer: ReturnType<typeof setTimeout> | undefined;
let nextId = 1;
const pending = new Map<number, { resolve: (r: GraphvizResult) => void; reject: (e: Error) => void }>();

function startWorker(): Promise<Worker | undefined> {
  worker ??= (async () => {
    try {
      // Webview resources cannot be loaded as workers directly; a blob URL of the script can.
      const res = await fetch(`${config.assets}/workers/graphviz.js`);
      if (!res.ok || typeof Worker === 'undefined') {
        return undefined;
      }
      const url = URL.createObjectURL(new Blob([await res.text()], { type: 'text/javascript' }));
      const w = new Worker(url);
      URL.revokeObjectURL(url);
      w.onmessage = (event: MessageEvent<GraphvizReply>) => {
        const reply = event.data;
        const job = pending.get(reply.id);
        pending.delete(reply.id);
        if ('error' in reply) {
          job?.reject(new Error(reply.error));
        } else {
          job?.resolve({ svg: reply.svg, background: reply.background });
        }
        scheduleIdle();
      };
      w.onerror = (event) => {
        // A broken worker: fail what is waiting, and lay out in the page from now on.
        event.preventDefault();
        for (const job of pending.values()) {
          job.reject(new Error(event.message || 'Graphviz worker failed'));
        }
        pending.clear();
        w.terminate();
        worker = Promise.resolve(undefined);
      };
      return w;
    } catch {
      return undefined;
    }
  })();
  return worker;
}

function scheduleIdle(): void {
  clearTimeout(idleTimer);
  if (pending.size) {
    return;
  }
  idleTimer = setTimeout(() => {
    const current = worker;
    worker = undefined;
    void current?.then((w) => w?.terminate());
  }, IDLE_MS);
}

type Viz = Awaited<ReturnType<(typeof import('@viz-js/viz'))['instance']>>;
let inPage: Promise<Viz> | undefined;

export async function renderGraphviz(source: string, opts: DiagramOptions): Promise<EngineResult> {
  clearTimeout(idleTimer);
  const w = await startWorker();
  if (!w) {
    inPage ??= import('@viz-js/viz').then((m) => m.instance());
    return layoutGraphviz(await inPage, source, opts.dark);
  }
  const id = nextId++;
  return new Promise<GraphvizResult>((resolve, reject) => {
    pending.set(id, { resolve, reject });
    w.postMessage({ id, source, dark: opts.dark });
  });
}
