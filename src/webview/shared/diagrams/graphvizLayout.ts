// Graphviz (DOT) layout with @viz-js/viz, shared by the worker and the in-page fallback.
// No DOM: it runs in a Web Worker.

type Viz = Awaited<ReturnType<(typeof import('@viz-js/viz'))['instance']>>;

const PT_TO_PX = 4 / 3;
const DARK_INK = '#d4d4d8';

export interface GraphvizResult {
  svg: string;
  background?: string;
}

export function layoutGraphviz(viz: Viz, source: string, dark: boolean): GraphvizResult {
  // Graphs that paint their own fills assume black text on them, so recolouring the ink would
  // hide it; those keep their colours on a light sheet instead.
  const ownColours = /\b(?:fillcolor|bgcolor|style\s*=\s*"?[^"\];]*(?:filled|radial|wedged|striped))/i.test(source);
  const ink: Record<string, string> = dark && !ownColours ? { color: DARK_INK, fontcolor: DARK_INK } : {};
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
  return { svg, background: dark && ownColours ? '#ffffff' : undefined };
}
