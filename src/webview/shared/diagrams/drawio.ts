// draw.io rendering with the official viewer code bundled in vendor/drawio. It runs fully
// offline: every remote path the viewer knows is pointed at an address that never resolves
// to a server, and the stencil library (AWS, Cisco, BPMN…) loads only when a diagram uses it.
import { drawioFromSvg } from '../../../common/drawioEmbed';
import { sanitizeLabel } from './sanitize';
import { loadVendorScript, vendorUrl } from './scripts';
import type { DiagramOptions, EngineResult } from './types';

interface MxGraph {
  getModel(): unknown;
  setEnabled(on: boolean): void;
  getLabel(cell: unknown): string | null;
  isHtmlLabel(cell: unknown): boolean;
  setShadowVisible(on: boolean, fire?: boolean): void;
  getSvg(...args: unknown[]): SVGSVGElement;
  destroy(): void;
  adaptiveColors?: string | null;
}

interface DrawioGlobals {
  Graph: { new (container: HTMLElement): MxGraph };
  Editor: { parseDiagramNode(node: Element): Element };
  mxCodec: new (doc: Document) => { decode(node: Element, into: unknown): unknown };
}

const MARGIN = 8;
let ready: Promise<DrawioGlobals> | undefined;

function loadViewer(): Promise<DrawioGlobals> {
  ready ??= (async () => {
    const offline = vendorUrl('drawio/none');
    Object.assign(window, {
      PROXY_URL: offline,
      STYLE_PATH: offline,
      SHAPES_PATH: offline,
      STENCIL_PATH: offline,
      DRAW_MATH_URL: offline,
      GRAPH_IMAGE_PATH: offline,
      mxImageBasePath: offline,
      mxBasePath: offline,
      mxLoadStylesheets: false,
      mxLoadResources: false,
    });
    await loadVendorScript('drawio/viewer-static.min.js');
    return window as unknown as DrawioGlobals;
  })();
  ready.catch(() => (ready = undefined));
  return ready;
}

function parseXml(text: string): Document {
  const doc = new DOMParser().parseFromString(text, 'text/xml');
  const error = doc.querySelector('parsererror');
  if (error) {
    throw new Error(/error on line[^\n]*?(?=\n|Below is)/i.exec(error.textContent ?? '')?.[0].trim() || 'Invalid XML');
  }
  return doc;
}

/** Cleans the HTML labels of a page before the viewer parses any of them. */
function sanitizeLabels(model: Element): void {
  for (const cell of model.getElementsByTagName('mxCell')) {
    if (!/(?:^|;)html=1/.test(cell.getAttribute('style') ?? '')) {
      continue;
    }
    for (const [owner, name] of [[cell, 'value'], [cell.parentElement, 'label']] as const) {
      const html = owner?.getAttribute(name);
      if (html?.includes('<')) {
        owner!.setAttribute(name, sanitizeLabel(html));
      }
    }
  }
}

export async function renderDrawio(source: string, opts: DiagramOptions): Promise<EngineResult> {
  const text = source.trim();
  const doc = parseXml(/^(?:<\?xml[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*|<!DOCTYPE[^>]*>\s*)*<svg\b/i.test(text) ? (drawioFromSvg(text) ?? text) : text);
  const root = doc.documentElement;
  const diagrams = root.localName === 'mxfile' ? [...root.getElementsByTagName('diagram')] : [];
  if (root.localName !== 'mxGraphModel' && !diagrams.length) {
    throw new Error('No draw.io diagram found (expected <mxfile> or <mxGraphModel>).');
  }
  const pages = diagrams.length ? diagrams.map((d, i) => d.getAttribute('name') || `Page-${i + 1}`) : ['Page-1'];
  const page = Math.max(0, Math.min(pages.length - 1, opts.page ?? 0));

  const { Graph, Editor, mxCodec } = await loadViewer();
  const model = diagrams.length ? Editor.parseDiagramNode(diagrams[page]) : root;
  if (!model || model.localName !== 'mxGraphModel') {
    throw new Error('The diagram page is empty or damaged.');
  }
  if (/mxgraph\./.test(new XMLSerializer().serializeToString(model))) {
    await loadVendorScript('drawio/stencils.min.js');
  }

  // The graph needs a live container to measure its labels.
  const host = document.createElement('div');
  host.style.cssText =
    'position:absolute;left:-99999px;top:0;width:1px;height:1px;overflow:hidden;font:normal 12px Helvetica,Arial,sans-serif;line-height:normal;letter-spacing:normal;text-align:left';
  document.body.append(host);
  const graph = new Graph(host);
  try {
    graph.setEnabled(false);
    sanitizeLabels(model);
    // Labels can also be assembled from placeholders (%name%), so clean the final text too.
    const getLabel = graph.getLabel.bind(graph);
    graph.getLabel = (cell) => {
      const label = getLabel(cell);
      return typeof label === 'string' && graph.isHtmlLabel(cell) ? sanitizeLabel(label) : label;
    };
    const adaptive = model.getAttribute('adaptiveColors');
    if (adaptive) {
      graph.adaptiveColors = adaptive;
    }
    if (model.getAttribute('shadow') === '1') {
      graph.setShadowVisible(true, false);
    }
    new mxCodec(model.ownerDocument).decode(model, graph.getModel());
    const bg = model.getAttribute('background');
    const background = bg && bg !== 'none' && bg !== 'default' ? bg : undefined;
    // getSvg(background, scale, border, nocrop, crisp, ignoreSelection, showText, imgExport,
    //        linkTarget, hasShadow, incExtFonts, theme)
    const svg = graph.getSvg(
      background ?? null, 1, MARGIN, false, null, true, null, null, '_blank', null, false,
      opts.dark ? 'dark' : 'light',
    );
    return { svg: new XMLSerializer().serializeToString(svg), pages, page };
  } finally {
    graph.destroy();
    host.remove();
  }
}
