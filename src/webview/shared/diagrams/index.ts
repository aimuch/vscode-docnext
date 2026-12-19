// One entry point for every diagram format: picks the engine, sanitises the SVG, measures
// it, and caches the result (re-rendering a page or switching themes back is then instant).
import type { DiagramKind } from '../../../common/diagrams';
import { sanitizeSvg } from './sanitize';
import type { DiagramOptions, EngineResult, RenderedDiagram } from './types';

export type { DiagramOptions, RenderedDiagram } from './types';

const CACHE_LIMIT = 40;
const cache = new Map<string, Promise<RenderedDiagram>>();

async function runEngine(kind: DiagramKind, source: string, opts: DiagramOptions): Promise<EngineResult> {
  switch (kind) {
    case 'mermaid':
      return (await import('./mermaid')).renderMermaid(source, opts);
    case 'drawio':
      return (await import('./drawio')).renderDrawio(source, opts);
    case 'plantuml':
      return (await import('./plantuml')).renderPlantUml(source, opts);
    case 'graphviz':
      return (await import('./graphviz')).renderGraphviz(source, opts);
    case 'excalidraw':
      return (await import('./excalidraw')).renderExcalidraw(source, opts);
  }
}

function measure(markup: string): { width: number; height: number } {
  const open = /<svg\b[^>]*>/i.exec(markup)?.[0] ?? '';
  const attr = (name: string) => new RegExp(`\\s${name}="([^"]*)"`, 'i').exec(open)?.[1] ?? '';
  const box = attr('viewBox').trim().split(/[\s,]+/).map(Number);
  const px = (name: string) => (/^[\d.]+(?:px)?$/.test(attr(name)) ? parseFloat(attr(name)) : 0);
  return {
    width: px('width') || (box.length === 4 && box[2] > 0 ? box[2] : 800),
    height: px('height') || (box.length === 4 && box[3] > 0 ? box[3] : 600),
  };
}

export function renderDiagram(kind: DiagramKind, source: string, opts: DiagramOptions): Promise<RenderedDiagram> {
  if (!source.trim()) {
    return Promise.reject(new Error('The diagram is empty.'));
  }
  const render = async (): Promise<RenderedDiagram> => {
    const raw = await runEngine(kind, source, opts);
    // Mermaid already sanitises in strict mode.
    const svg = kind === 'mermaid' ? raw.svg : sanitizeSvg(raw.svg);
    if (!/<svg\b/i.test(svg)) {
      throw new Error('The diagram could not be drawn.');
    }
    return { ...raw, ...measure(svg), svg, pages: raw.pages ?? [''], page: raw.page ?? 0 };
  };
  // Mermaid ids are unique per render and PlantUML may read other files: never reuse those.
  if (kind === 'mermaid' || (kind === 'plantuml' && /^\s*!(?:include|theme\b.*\bfrom\b)/m.test(source))) {
    return render();
  }
  const key = `${kind}|${opts.dark ? 1 : 0}|${opts.page ?? 0}|${source}`;
  const hit = cache.get(key);
  if (hit) {
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }
  const pending = render();
  cache.set(key, pending);
  pending.catch(() => cache.delete(key));
  if (cache.size > CACHE_LIMIT) {
    cache.delete(cache.keys().next().value!);
  }
  return pending;
}

/** Builds the SVG element for a rendered diagram, ready to insert into the page. */
export function diagramElement(diagram: RenderedDiagram): SVGSVGElement {
  const holder = document.createElement('div');
  holder.innerHTML = diagram.svg;
  const svg = holder.querySelector('svg')!;
  for (const link of svg.querySelectorAll('a')) {
    // One plain `href` per link, so the page's click handler sees (and controls) all of them.
    const href = link.getAttribute('href') ?? link.getAttribute('xlink:href');
    link.removeAttribute('xlink:href');
    if (href) {
      link.setAttribute('href', href);
    }
  }
  return svg;
}
