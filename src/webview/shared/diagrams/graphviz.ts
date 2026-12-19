// Graphviz (DOT) through the WebAssembly build in @viz-js/viz.
import type { DiagramOptions, EngineResult } from './types';

type Viz = Awaited<ReturnType<(typeof import('@viz-js/viz'))['instance']>>;
let ready: Promise<Viz> | undefined;

const PT_TO_PX = 4 / 3;
const DARK_INK = '#d4d4d8';

export async function renderGraphviz(source: string, opts: DiagramOptions): Promise<EngineResult> {
  ready ??= import('@viz-js/viz').then((m) => m.instance());
  const viz = await ready;
  // Graphs that paint their own fills assume black text on them, so recolouring the ink would
  // hide it; those keep their colours on a light sheet instead.
  const ownColours = /\b(?:fillcolor|bgcolor|style\s*=\s*"?[^"\];]*(?:filled|radial|wedged|striped))/i.test(source);
  const ink: Record<string, string> = opts.dark && !ownColours ? { color: DARK_INK, fontcolor: DARK_INK } : {};
  const result = viz.render(source, {
    format: 'svg',
    graphAttributes: { bgcolor: 'transparent', ...ink },
    nodeAttributes: ink,
    edgeAttributes: ink,
  });
  if (result.status !== 'success') {
    throw new Error(result.errors.map((e) => e.message).join('\n') || 'Graphviz could not lay out this graph.');
  }
  const svg = (result.output as string)
    .slice((result.output as string).indexOf('<svg'))
    .replace(/^<svg width="([\d.]+)pt" height="([\d.]+)pt"/, (_, w: string, h: string) => {
      return `<svg width="${(Number(w) * PT_TO_PX).toFixed(2)}" height="${(Number(h) * PT_TO_PX).toFixed(2)}"`;
    });
  return { svg, background: opts.dark && ownColours ? '#ffffff' : undefined };
}
