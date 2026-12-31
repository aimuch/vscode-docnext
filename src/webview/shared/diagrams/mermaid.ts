// Mermaid, loaded on first use (it is several MB).
import type { DiagramEdgeStyle } from '../../../common/protocol';
import { getAppearance } from '../appearance';
import type { DiagramOptions, EngineResult } from './types';

type Mermaid = (typeof import('mermaid'))['default'];
type MermaidConfig = Parameters<Mermaid['initialize']>[0];
let loader: Promise<Mermaid> | undefined;
let seq = 0;

type Rgb = [number, number, number];

/**
 * Categorical hues for pie slices and similar marks, in a fixed order that keeps neighbours
 * apart for colour-blind readers (checked against light and dark editor backgrounds).
 */
const SERIES = {
  light: ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647'],
  dark: ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23', '#9887ef', '#eb6263'],
};

const FALLBACK = {
  light: { bg: '#ffffff', fg: '#1f2328', accent: '#0969da' },
  dark: { bg: '#1e1e1e', fg: '#d4d4d4', accent: '#4daafc' },
};

let probe: CanvasRenderingContext2D | null | undefined;

/** Any CSS colour (including `var()` and `color-mix()`) as RGB, or undefined if transparent or unknown. */
function resolveColor(css: string): Rgb | undefined {
  const holder = document.querySelector('.markdown-body') ?? document.body;
  const span = document.createElement('span');
  span.style.display = 'none';
  span.style.color = css;
  holder.append(span);
  const computed = getComputedStyle(span).color;
  span.remove();
  probe ??= document.createElement('canvas').getContext('2d');
  if (!probe || !computed) {
    return undefined;
  }
  // The canvas turns every colour syntax the page understands into #rrggbb or rgba().
  probe.fillStyle = '#010203';
  probe.fillStyle = computed;
  const out = probe.fillStyle;
  const hex = /^#([0-9a-f]{6})$/i.exec(out);
  if (hex) {
    const n = parseInt(hex[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  const rgba = /^rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\)$/.exec(out);
  if (rgba && (rgba[4] === undefined || Number(rgba[4]) > 0.5)) {
    return [Number(rgba[1]), Number(rgba[2]), Number(rgba[3])];
  }
  return undefined;
}

function hex([r, g, b]: Rgb): string {
  return `#${[r, g, b].map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('')}`;
}

/** `amount` of `top` laid over `base`. */
function mix(base: Rgb, top: Rgb, amount: number): Rgb {
  return [0, 1, 2].map((i) => base[i] + (top[i] - base[i]) * amount) as Rgb;
}

function fontFamily(): string {
  const holder = document.querySelector('.markdown-body') ?? document.body;
  return getComputedStyle(holder).fontFamily || 'sans-serif';
}

/**
 * Theme built from the colours around the diagram, so it sits in the page instead of on it:
 * nodes are a light tint of the text colour, groups a fainter one, edge labels cut the lines
 * with the page background, and the accent is kept for what Mermaid highlights.
 */
export function mermaidTheme(dark: boolean): { themeVariables: Record<string, string | boolean>; key: string } {
  const fallback = dark ? FALLBACK.dark : FALLBACK.light;
  const pick = (css: string, def: string) => resolveColor(css) ?? resolveColor(def)!;
  const bg = pick('var(--md-bg, var(--vscode-editor-background))', fallback.bg);
  const fg = pick('var(--md-fg, var(--vscode-editor-foreground))', fallback.fg);
  const accent = pick('var(--md-link, var(--vscode-textLink-foreground))', fallback.accent);
  const node = mix(bg, fg, dark ? 0.08 : 0.045);
  const nodeBorder = mix(bg, fg, dark ? 0.32 : 0.26);
  const cluster = mix(bg, fg, dark ? 0.035 : 0.022);
  const clusterBorder = mix(bg, fg, dark ? 0.22 : 0.18);
  const line = mix(bg, fg, dark ? 0.5 : 0.45);
  const muted = mix(bg, fg, 0.72);
  const second = mix(node, accent, dark ? 0.16 : 0.1);
  const third = mix(bg, fg, dark ? 0.12 : 0.07);
  const font = fontFamily();
  const vars: Record<string, string | boolean> = {
    darkMode: dark,
    background: hex(bg),
    fontFamily: font,
    fontSize: '14px',
    primaryColor: hex(node),
    primaryBorderColor: hex(nodeBorder),
    primaryTextColor: hex(fg),
    secondaryColor: hex(second),
    secondaryBorderColor: hex(mix(nodeBorder, accent, 0.35)),
    secondaryTextColor: hex(fg),
    tertiaryColor: hex(third),
    tertiaryBorderColor: hex(nodeBorder),
    tertiaryTextColor: hex(fg),
    mainBkg: hex(node),
    nodeBorder: hex(nodeBorder),
    nodeTextColor: hex(fg),
    textColor: hex(fg),
    titleColor: hex(fg),
    lineColor: hex(line),
    defaultLinkColor: hex(line),
    arrowheadColor: hex(line),
    clusterBkg: hex(cluster),
    clusterBorder: hex(clusterBorder),
    edgeLabelBackground: hex(bg),
    labelBackground: hex(bg),
    noteBkgColor: hex(mix(bg, accent, dark ? 0.14 : 0.08)),
    noteBorderColor: hex(mix(nodeBorder, accent, 0.4)),
    noteTextColor: hex(fg),
    // Sequence diagrams.
    actorBkg: hex(node),
    actorBorder: hex(nodeBorder),
    actorTextColor: hex(fg),
    actorLineColor: hex(clusterBorder),
    signalColor: hex(line),
    signalTextColor: hex(fg),
    labelBoxBkgColor: hex(node),
    labelBoxBorderColor: hex(nodeBorder),
    labelTextColor: hex(fg),
    loopTextColor: hex(muted),
    activationBkgColor: hex(third),
    activationBorderColor: hex(nodeBorder),
    sequenceNumberColor: hex(bg),
  };
  // Pie charts: distinct hues with a background-coloured gap between slices. Slices past the
  // eighth get neutral steps instead of made-up hues.
  const series = dark ? SERIES.dark : SERIES.light;
  for (let i = 0; i < 12; i++) {
    vars[`pie${i + 1}`] = series[i] ?? hex(mix(bg, fg, 0.3 + (i - series.length) * 0.1));
  }
  Object.assign(vars, {
    pieStrokeColor: hex(bg),
    pieStrokeWidth: '2px',
    pieOuterStrokeColor: hex(bg),
    pieOuterStrokeWidth: '0px',
    pieSectionTextColor: '#ffffff',
    pieTitleTextColor: hex(fg),
    pieLegendTextColor: hex(fg),
    pieOpacity: '1',
    // Gantt charts.
    taskBkgColor: hex(mix(bg, accent, dark ? 0.45 : 0.25)),
    taskBorderColor: hex(accent),
    taskTextColor: hex(fg),
    taskTextLightColor: hex(fg),
    taskTextDarkColor: hex(fg),
    taskTextOutsideColor: hex(fg),
    activeTaskBkgColor: hex(mix(bg, accent, dark ? 0.7 : 0.5)),
    activeTaskBorderColor: hex(accent),
    doneTaskBkgColor: hex(third),
    doneTaskBorderColor: hex(nodeBorder),
    critBkgColor: hex(mix(bg, resolveColor(series[7])!, dark ? 0.55 : 0.35)),
    critBorderColor: series[7],
    gridColor: hex(clusterBorder),
    sectionBkgColor: hex(cluster),
    altSectionBkgColor: hex(bg),
    sectionBkgColor2: hex(cluster),
    todayLineColor: series[7],
  });
  return { themeVariables: vars, key: [bg, fg, accent].map(hex).join() + font };
}

/** The flowchart line style chosen in the settings. */
export function mermaidEdgeStyle(): DiagramEdgeStyle {
  return getAppearance().diagramEdges ?? 'curved';
}

function config(dark: boolean): MermaidConfig {
  const { themeVariables } = mermaidTheme(dark);
  const edges = mermaidEdgeStyle();
  return {
    startOnLoad: false,
    securityLevel: 'strict',
    theme: 'base',
    look: 'classic',
    // Mermaid 12 defaults to ELK, whose right-angled edges tangle as soon as a node fans out,
    // so it is only used when right angles are asked for. A diagram's own `layout` or `curve`
    // in its config still overrides this.
    layout: edges === 'orthogonal' ? 'elk' : 'dagre',
    themeVariables,
    fontFamily: themeVariables.fontFamily as string,
    flowchart: {
      // Mermaid 12 wraps labels at 120px, which turns any real sentence into a narrow tower.
      wrappingWidth: 180,
      padding: 12,
      nodeSpacing: 30,
      rankSpacing: 44,
      diagramPadding: 12,
      curve: edges === 'straight' ? 'linear' : 'basis',
    },
    themeCSS: [
      // Softer shapes and thinner lines than Mermaid's defaults.
      '.node rect, .node polygon, .node circle, .node ellipse, .node path { stroke-width: 1px; }',
      '.node rect { rx: 6px; ry: 6px; }',
      '.cluster rect { rx: 8px; ry: 8px; stroke-width: 1px; stroke-dasharray: 4 3; }',
      '.cluster-label .nodeLabel, .cluster-label span, .cluster-label p { font-weight: 600; }',
      '.flowchart-link { stroke-width: 1.25px; }',
      '.edgeLabel, .edgeLabel p, .labelBkg { font-size: 12px; }',
      '.nodeLabel p, .edgeLabel p, .cluster-label p { margin: 0; }',
    ].join('\n'),
  } as MermaidConfig;
}

export async function renderMermaid(source: string, opts: DiagramOptions): Promise<EngineResult> {
  loader ??= import('mermaid').then((m) => m.default);
  const mermaid = await loader;
  mermaid.initialize(config(opts.dark));
  const id = `dv-mermaid-${++seq}`;
  try {
    return { svg: (await mermaid.render(id, source)).svg };
  } finally {
    // Mermaid leaves its temporary measuring nodes in <body> when rendering throws.
    document.getElementById(id)?.remove();
    document.getElementById(`d${id}`)?.remove();
  }
}
