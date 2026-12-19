// PlantUML through the official JavaScript build (@plantuml/core): no Java, no server.
import { splitPlantUml } from '../../../common/diagrams';
import { t } from '../api';
import type { DiagramOptions, EngineResult } from './types';

type Engine = typeof import('@plantuml/core');

interface PlantUmlHost {
  PLANTUML_VIZ?: unknown;
  PLANTUML_STDLIB_LOADER?: (url: string, ok: () => void, err: (message: string) => void) => void;
  PLANTUML_FILE_LOADER?: (
    path: string,
    from: string | null,
    ok: (id: string, text: string) => void,
    err: (message: string) => void,
  ) => void;
}

const host = globalThis as PlantUmlHost;
let ready: Promise<Engine> | undefined;
let currentBase = '';
/** Includes the engine could not get during the current render, to explain a failure. */
let missing: string[] = [];
let missingLibrary = false;
let queue: Promise<unknown> = Promise.resolve();

function loadEngine(): Promise<Engine> {
  ready ??= (async () => {
    host.PLANTUML_VIZ = await import('@viz-js/viz');
    // The standard library bundles are hosted on the web; DocNext never fetches them.
    host.PLANTUML_STDLIB_LOADER = (url, _ok, err) => {
      missingLibrary = true;
      err(`standard library not available offline: ${url}`);
    };
    host.PLANTUML_FILE_LOADER = (path, from, ok, err) => {
      const fail = (reason: string) => {
        missing.push(path);
        err(reason);
      };
      try {
        const url = new URL(path, from ?? currentBase);
        // Only files the webview itself may read (the document folder and the workspace).
        if (!currentBase || url.origin !== new URL(currentBase).origin) {
          return fail(`Not a local file: ${path}`);
        }
        fetch(url)
          .then((r) => (r.ok ? r.text() : Promise.reject(new Error(`HTTP ${r.status}`))))
          .then((text) => ok(url.href, text))
          .catch((e: unknown) => fail(String(e)));
      } catch (e) {
        fail(String(e));
      }
    };
    return import('@plantuml/core');
  })();
  ready.catch(() => (ready = undefined));
  return ready;
}

/** The engine draws syntax errors as a picture; turn that picture back into a message. */
function errorIn(svg: string, lineOffset: number): string | undefined {
  if (!/\[From [^\]]*\(line \d+\)\s*\]/.test(svg)) {
    return undefined;
  }
  const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
  const texts = [...doc.querySelectorAll('text')].map((n) => (n.textContent ?? '').replace(/\u00a0/g, ' '));
  const at = texts.findIndex((x) => /\[From [^\]]*\(line \d+\)/.test(x));
  const line = Number(/\(line (\d+)\)/.exec(texts[at])![1]) - lineOffset;
  const rest = texts.slice(at + 1).filter((x) => x.trim());
  const reason = rest.pop()?.trim() || 'Syntax error';
  const code = rest.pop()?.trim();
  return `Line ${line}: ${reason}${code ? `\n${code}` : ''}`;
}

export async function renderPlantUml(source: string, opts: DiagramOptions): Promise<EngineResult> {
  const blocks = splitPlantUml(source);
  const page = Math.max(0, Math.min(blocks.length - 1, opts.page ?? 0));
  const block = blocks[page];
  const engine = await loadEngine();
  // Optional data sets are only loaded for diagrams that use them.
  await Promise.all([
    /^\s*!theme\b/m.test(block.source) ? import('@plantuml/core/themes.js') : undefined,
    /<&[\w-]+/.test(block.source) ? import('@plantuml/core/openiconic.js') : undefined,
    /<(?:#[^:>]*)?:[\w+-]+:>/.test(block.source) ? import('@plantuml/core/emoji.js') : undefined,
  ]);
  // One at a time: the include callbacks are global.
  const run = queue.then(async () => {
    currentBase = opts.baseUrl ?? '';
    missing = [];
    missingLibrary = false;
    const svg = await new Promise<string>((resolve, reject) => {
      engine.renderToString(block.source.split('\n'), resolve, (m) => reject(new Error(m)), { dark: opts.dark });
    });
    const message = errorIn(svg, block.lineOffset);
    if (message) {
      const hints = [...new Set(missing)].map((path) => t('loadFailed', path));
      throw new Error([message, ...hints, ...(missingLibrary ? [t('plantumlStdlib')] : [])].join('\n'));
    }
    return svg;
  });
  queue = run.catch(() => undefined);
  return { svg: await run, pages: blocks.map((b) => b.name), page };
}
