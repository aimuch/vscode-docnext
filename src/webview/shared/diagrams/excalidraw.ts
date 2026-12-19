// Excalidraw scenes drawn with Rough.js, the same hand-drawn engine Excalidraw uses. Element
// seeds are honoured, so strokes match the original drawing. The official package is not used:
// it needs `eval` and fetches fonts from the network, which a webview must not do.
import { getStroke } from 'perfect-freehand';
import rough from 'roughjs';
import type { Options } from 'roughjs/bin/core';
import { vendorUrl } from './scripts';
import type { DiagramOptions, EngineResult } from './types';

type Point = [number, number];
type Arrowhead = string | null | undefined;

interface ExElement {
  id: string;
  type: string;
  x: number;
  y: number;
  width: number;
  height: number;
  angle?: number;
  strokeColor?: string;
  backgroundColor?: string;
  fillStyle?: string;
  strokeWidth?: number;
  strokeStyle?: string;
  roughness?: number;
  opacity?: number;
  seed?: number;
  roundness?: { type: number; value?: number } | null;
  isDeleted?: boolean;
  frameId?: string | null;
  points?: [number, number, number?][];
  pressures?: number[];
  simulatePressure?: boolean;
  startArrowhead?: Arrowhead;
  endArrowhead?: Arrowhead;
  elbowed?: boolean;
  text?: string;
  fontSize?: number;
  fontFamily?: number;
  textAlign?: string;
  lineHeight?: number;
  containerId?: string | null;
  fileId?: string | null;
  scale?: [number, number];
  name?: string | null;
  link?: string | null;
}

interface ExScene {
  elements?: ExElement[];
  files?: Record<string, { dataURL?: string }>;
}

const PADDING = 16;
const HAND_FONTS = `Excalifont, Xiaolai, "Xiaolai SC", "Kaiti SC", KaiTi, "Segoe Print", "Comic Sans MS", cursive`;
const MONO_FONTS = `"Cascadia Code", "Comic Shanns", ui-monospace, Menlo, Consolas, monospace`;
const SANS_FONTS = `Nunito, Helvetica, Arial, "PingFang SC", "Microsoft YaHei", sans-serif`;
/** Excalidraw's fontFamily ids. 1 (Virgil) is the predecessor of 5 (Excalifont). */
const FONTS: Record<number, string> = {
  1: HAND_FONTS,
  2: SANS_FONTS,
  3: MONO_FONTS,
  5: HAND_FONTS,
  6: SANS_FONTS,
  7: SANS_FONTS,
  8: MONO_FONTS,
  9: SANS_FONTS,
};

const generator = rough.generator();
const n = (v: number) => String(Math.round(v * 100) / 100);
const num = (v: unknown, fallback = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const isClear = (colour: string | undefined) => !colour || colour === 'transparent' || /^#[0-9a-f]{6}00$/i.test(colour);

let fontCss: Promise<string> | undefined;

/** The hand-drawn font as a data URI, so exported files look the same everywhere. */
function handFont(): Promise<string> {
  fontCss ??= (async () => {
    const res = await fetch(vendorUrl('excalifont/Excalifont-Regular.woff2'));
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    let bin = '';
    for (const byte of new Uint8Array(await res.arrayBuffer())) {
      bin += String.fromCharCode(byte);
    }
    return `@font-face{font-family:Excalifont;src:url(data:font/woff2;base64,${btoa(bin)}) format("woff2")}`;
  })();
  return fontCss.catch(() => {
    fontCss = undefined;
    return '';
  });
}

function roughOptions(el: ExElement, continuous = false): Options {
  const width = num(el.strokeWidth, 2);
  const solid = (el.strokeStyle ?? 'solid') === 'solid';
  const longest = Math.max(el.width, el.height);
  const shortest = Math.min(el.width, el.height);
  let roughness = num(el.roughness, 1);
  // Small shapes drawn at full roughness become unreadable scribbles.
  if (!((shortest >= 20 && longest >= 50) || (shortest >= 15 && el.roundness) || (el.points && longest >= 50))) {
    roughness = Math.min(roughness / (longest < 10 ? 3 : 2), 2.5);
  }
  const options: Options = {
    seed: num(el.seed, 1) || 1,
    strokeLineDash:
      el.strokeStyle === 'dashed' ? [8, 8 + width] : el.strokeStyle === 'dotted' ? [1.5, 6 + width] : undefined,
    disableMultiStroke: !solid,
    strokeWidth: solid ? width : width + 0.5,
    fillWeight: width / 2,
    hachureGap: width * 4,
    roughness,
    stroke: el.strokeColor ?? '#1e1e1e',
    preserveVertices: continuous || num(el.roughness, 1) < 2,
  };
  const closed = !el.points || isLoop(el.points);
  if (closed && el.type !== 'arrow' && !isClear(el.backgroundColor)) {
    options.fill = el.backgroundColor;
    options.fillStyle = el.fillStyle ?? 'solid';
    if (el.type === 'ellipse') {
      options.curveFitting = 1;
    }
  }
  return options;
}

function isLoop(points: readonly [number, number, number?][]): boolean {
  const a = points[0];
  const b = points[points.length - 1];
  return points.length >= 4 && Math.hypot(a[0] - b[0], a[1] - b[1]) <= 8;
}

function cornerRadius(side: number, el: ExElement): number {
  if (!el.roundness) {
    return 0;
  }
  const fixed = num(el.roundness.value, 32);
  return el.roundness.type === 3 && side > fixed / 0.25 ? fixed : side * 0.25;
}

type Drawable = ReturnType<typeof generator.path>;

function paths(drawable: Drawable, dash?: number[]): string {
  // Ellipse outlines overlap themselves, so even-odd would punch a hole into their fill.
  const evenOdd = drawable.shape === 'curve' || drawable.shape === 'polygon';
  return generator
    .toPaths(drawable)
    .map((p) => {
      const isFill = p.fill !== undefined && p.fill !== 'none';
      const dashes = dash && !isFill && p.strokeWidth ? ` stroke-dasharray="${dash.join(' ')}"` : '';
      const rule = isFill && evenOdd ? ' fill-rule="evenodd"' : '';
      return `<path d="${p.d}" stroke="${esc(p.stroke)}" stroke-width="${n(p.strokeWidth)}" fill="${esc(p.fill ?? 'none')}"${rule}${dashes}/>`;
    })
    .join('');
}

function shape(el: ExElement): string {
  const o = roughOptions(el, Boolean(el.roundness));
  const { width: w, height: h } = el;
  if (el.type === 'ellipse') {
    return paths(generator.ellipse(w / 2, h / 2, w, h, o), o.strokeLineDash);
  }
  if (el.type === 'diamond') {
    const cx = Math.floor(w / 2) + 1;
    const cy = Math.floor(h / 2) + 1;
    if (!el.roundness) {
      return paths(generator.polygon([[cx, 0], [w, cy], [cx, h], [0, cy]], o), o.strokeLineDash);
    }
    const v = cornerRadius(Math.abs(cx), el);
    const r = cornerRadius(Math.abs(cy), el);
    const d =
      `M ${cx + v} ${r} L ${w - v} ${cy - r} C ${w} ${cy}, ${w} ${cy}, ${w - v} ${cy + r} ` +
      `L ${cx + v} ${h - r} C ${cx} ${h}, ${cx} ${h}, ${cx - v} ${h - r} ` +
      `L ${v} ${cy + r} C 0 ${cy}, 0 ${cy}, ${v} ${cy - r} L ${cx - v} ${r} C ${cx} 0, ${cx} 0, ${cx + v} ${r}`;
    return paths(generator.path(d, o), o.strokeLineDash);
  }
  const r = cornerRadius(Math.min(w, h), el);
  if (!r) {
    return paths(generator.rectangle(0, 0, w, h, o), o.strokeLineDash);
  }
  const d =
    `M ${r} 0 L ${w - r} 0 Q ${w} 0, ${w} ${r} L ${w} ${h - r} Q ${w} ${h}, ${w - r} ${h} ` +
    `L ${r} ${h} Q 0 ${h}, 0 ${h - r} L 0 ${r} Q 0 0, ${r} 0`;
  return paths(generator.path(d, o), o.strokeLineDash);
}

/** Right-angled connector with rounded corners. */
function elbowPath(points: Point[]): string {
  let d = `M ${points[0][0]} ${points[0][1]}`;
  for (let i = 1; i < points.length - 1; i++) {
    const [a, b, c] = [points[i - 1], points[i], points[i + 1]];
    const before = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const after = Math.hypot(c[0] - b[0], c[1] - b[1]) || 1;
    const r = Math.min(16, before / 2, after / 2);
    d += ` L ${b[0] + ((a[0] - b[0]) / before) * r} ${b[1] + ((a[1] - b[1]) / before) * r}`;
    d += ` Q ${b[0]} ${b[1]}, ${b[0] + ((c[0] - b[0]) / after) * r} ${b[1] + ((c[1] - b[1]) / after) * r}`;
  }
  const last = points[points.length - 1];
  return `${d} L ${last[0]} ${last[1]}`;
}

function rotate([x, y]: Point, [cx, cy]: Point, degrees: number): Point {
  const a = (degrees * Math.PI) / 180;
  return [(x - cx) * Math.cos(a) - (y - cy) * Math.sin(a) + cx, (x - cx) * Math.sin(a) + (y - cy) * Math.cos(a) + cy];
}

const HEAD_SIZE: Record<string, number> = { arrow: 30, diamond: 12, diamond_outline: 12 };

function arrowhead(el: ExElement, points: Point[], which: 'start' | 'end'): string {
  const kind = which === 'start' ? el.startArrowhead : el.endArrowhead;
  if (!kind || points.length < 2) {
    return '';
  }
  const tip = which === 'start' ? points[0] : points[points.length - 1];
  const prev = which === 'start' ? points[1] : points[points.length - 2];
  const length = Math.hypot(tip[0] - prev[0], tip[1] - prev[1]);
  if (!length) {
    return '';
  }
  const size = Math.min(HEAD_SIZE[kind] ?? (kind.startsWith('crowfoot') || kind.startsWith('cardinality') ? 20 : 15), length * (kind.startsWith('diamond') ? 0.25 : 0.5));
  const unit: Point = [(tip[0] - prev[0]) / length, (tip[1] - prev[1]) / length];
  const back: Point = [tip[0] - unit[0] * size, tip[1] - unit[1] * size];
  const stroke = el.strokeColor ?? '#1e1e1e';
  const base = roughOptions(el);
  const outline = kind.endsWith('_outline');
  const line: Options = { ...base, fill: undefined, strokeLineDash: undefined, disableMultiStroke: false };
  const filled: Options = {
    ...line,
    fill: outline ? '#ffffff' : stroke,
    fillStyle: 'solid',
    roughness: Math.min(1, base.roughness ?? 1),
  };
  if (kind === 'dot' || kind.startsWith('circle')) {
    const diameter = size + num(el.strokeWidth, 2) - 2;
    return paths(generator.circle(tip[0] - (unit[0] * size) / 2, tip[1] - (unit[1] * size) / 2, diameter, filled));
  }
  const angle = kind === 'bar' ? 90 : kind === 'arrow' ? 20 : 25;
  const left = rotate(back, tip, -angle);
  const right = rotate(back, tip, angle);
  if (kind.startsWith('triangle')) {
    return paths(generator.polygon([tip, left, right], filled));
  }
  if (kind.startsWith('diamond')) {
    const far: Point = [tip[0] - unit[0] * size * 2, tip[1] - unit[1] * size * 2];
    return paths(generator.polygon([tip, left, far, right], filled));
  }
  if (/many/.test(kind)) {
    // Crow's foot: the fork opens towards the shape the arrow points at.
    const a: Point = [left[0] + (tip[0] - back[0]), left[1] + (tip[1] - back[1])];
    const b: Point = [right[0] + (tip[0] - back[0]), right[1] + (tip[1] - back[1])];
    return paths(generator.line(back[0], back[1], a[0], a[1], line)) + paths(generator.line(back[0], back[1], b[0], b[1], line));
  }
  if (/one/.test(kind)) {
    return paths(generator.line(left[0], left[1], right[0], right[1], line));
  }
  return paths(generator.line(left[0], left[1], tip[0], tip[1], line)) + paths(generator.line(right[0], right[1], tip[0], tip[1], line));
}

function linear(el: ExElement): string {
  const points = (el.points?.length ? el.points : [[0, 0]]).map((p): Point => [num(p[0]), num(p[1])]);
  if (points.length < 2) {
    return '';
  }
  const o = roughOptions(el, true);
  let drawable: Drawable;
  if (el.elbowed) {
    drawable = generator.path(elbowPath(points), o);
  } else if (el.roundness) {
    drawable = generator.curve(points, o);
  } else {
    drawable = o.fill ? generator.polygon(points, o) : generator.linearPath(points, o);
  }
  const heads = el.type === 'arrow' || el.startArrowhead || el.endArrowhead;
  return (
    paths(drawable, o.strokeLineDash) + (heads ? arrowhead(el, points, 'start') + arrowhead(el, points, 'end') : '')
  );
}

function freedraw(el: ExElement): string {
  const points = el.points ?? [];
  const simulate = el.simulatePressure !== false;
  const input = simulate ? points.map((p) => [p[0], p[1]]) : points.map((p, i) => [p[0], p[1], el.pressures?.[i] ?? 0.5]);
  const outline = getStroke(input, {
    simulatePressure: simulate,
    size: num(el.strokeWidth, 2) * 4.25,
    thinning: 0.6,
    smoothing: 0.5,
    streamline: 0.5,
    easing: (t) => Math.sin((t * Math.PI) / 2),
    last: true,
  });
  if (!outline.length) {
    return '';
  }
  let d = `M ${n(outline[0][0])} ${n(outline[0][1])} Q`;
  outline.forEach(([x, y], i) => {
    const [x1, y1] = outline[(i + 1) % outline.length];
    d += ` ${n(x)} ${n(y)} ${n((x + x1) / 2)} ${n((y + y1) / 2)}`;
  });
  const fill = isLoop(points) && !isClear(el.backgroundColor)
    ? paths(generator.curve(points.map((p): Point => [p[0], p[1]]), { ...roughOptions(el), stroke: 'none' }))
    : '';
  return `${fill}<path d="${d} Z" fill="${esc(el.strokeColor ?? '#1e1e1e')}" stroke="none"/>`;
}

function text(el: ExElement): string {
  const size = num(el.fontSize, 20);
  const line = size * num(el.lineHeight, 1.25);
  const family = num(el.fontFamily, 5);
  const [ascent, descent] = FONTS[family] === HAND_FONTS || !FONTS[family] ? [0.886, 0.374] : [0.93, 0.23];
  const baseline = (line - size * (ascent + descent)) / 2 + size * ascent;
  const anchor = el.textAlign === 'center' ? 'middle' : el.textAlign === 'right' ? 'end' : 'start';
  const x = anchor === 'middle' ? el.width / 2 : anchor === 'end' ? el.width : 0;
  return (el.text ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map(
      (row, i) =>
        `<text x="${n(x)}" y="${n(i * line + baseline)}" font-family="${esc(FONTS[family] ?? HAND_FONTS)}" ` +
        `font-size="${n(size)}px" fill="${esc(el.strokeColor ?? '#1e1e1e')}" text-anchor="${anchor}" ` +
        `style="white-space:pre">${esc(row)}</text>`,
    )
    .join('');
}

function image(el: ExElement, files: ExScene['files']): string {
  const url = el.fileId ? files?.[el.fileId]?.dataURL : undefined;
  if (!url || !/^data:image\//i.test(url)) {
    return `<rect width="${n(el.width)}" height="${n(el.height)}" fill="none" stroke="#999" stroke-dasharray="6 4"/>`;
  }
  const [sx, sy] = el.scale ?? [1, 1];
  const flip = sx !== 1 || sy !== 1 ? ` transform="translate(${sx < 0 ? n(el.width) : 0} ${sy < 0 ? n(el.height) : 0}) scale(${sx} ${sy})"` : '';
  return `<image href="${esc(url)}" width="${n(el.width)}" height="${n(el.height)}" preserveAspectRatio="none"${flip}/>`;
}

function frame(el: ExElement): string {
  const name = el.name || (el.type === 'magicframe' ? 'AI Frame' : 'Frame');
  return (
    `<rect width="${n(el.width)}" height="${n(el.height)}" rx="8" fill="none" stroke="#bbb" stroke-width="2"/>` +
    `<text x="0" y="-6" font-family="${esc(SANS_FONTS)}" font-size="14px" fill="#999">${esc(name)}</text>`
  );
}

function draw(el: ExElement, files: ExScene['files']): string {
  switch (el.type) {
    case 'rectangle':
    case 'diamond':
    case 'ellipse':
    case 'embeddable':
    case 'iframe':
      return shape(el);
    case 'line':
    case 'arrow':
      return linear(el);
    case 'freedraw':
      return freedraw(el);
    case 'text':
      return text(el);
    case 'image':
      return image(el, files);
    case 'frame':
    case 'magicframe':
      return frame(el);
    default:
      return '';
  }
}

/** Corners of an element after rotation, in scene coordinates. */
function corners(el: ExElement): Point[] {
  let [x0, y0, x1, y1] = [0, 0, el.width, el.height];
  if (el.points?.length) {
    const xs = el.points.map((p) => num(p[0]));
    const ys = el.points.map((p) => num(p[1]));
    [x0, y0, x1, y1] = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  }
  if (el.type === 'frame' || el.type === 'magicframe') {
    y0 -= 22;
  }
  const [cx, cy] = centre(el);
  const degrees = (num(el.angle) * 180) / Math.PI;
  return ([[x0, y0], [x1, y0], [x1, y1], [x0, y1]] as Point[])
    .map((p) => rotate(p, [cx, cy], degrees))
    .map(([x, y]): Point => [x + el.x, y + el.y]);
}

function centre(el: ExElement): Point {
  if (!el.points?.length) {
    return [el.width / 2, el.height / 2];
  }
  const xs = el.points.map((p) => num(p[0]));
  const ys = el.points.map((p) => num(p[1]));
  return [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
}

export async function renderExcalidraw(source: string, opts: DiagramOptions): Promise<EngineResult> {
  const scene = JSON.parse(source) as ExScene;
  if (!scene || !Array.isArray(scene.elements)) {
    throw new Error('No Excalidraw scene found (expected an "elements" list).');
  }
  const elements = scene.elements
    .filter((el) => el && typeof el === 'object' && !el.isDeleted)
    .map((el) => ({ ...el, x: num(el.x), y: num(el.y), width: num(el.width), height: num(el.height) }));
  if (!elements.length) {
    throw new Error('The drawing is empty.');
  }

  let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of elements.flatMap(corners)) {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  const dx = PADDING - minX;
  const dy = PADDING - minY;
  const width = maxX - minX + PADDING * 2;
  const height = maxY - minY + PADDING * 2;

  // Ids are unique per drawing, as several drawings can share one page.
  const uid = `ex${Math.random().toString(36).slice(2, 8)}`;
  const frames = new Map(elements.filter((el) => /frame$/.test(el.type) && el.type !== 'iframe').map((el, i) => [el.id, { el, clip: `${uid}-f${i}` }]));
  const labels = new Map(elements.filter((el) => el.type === 'text' && el.containerId).map((el) => [el.containerId!, el]));
  let defs = '';
  for (const { el, clip } of frames.values()) {
    defs += `<clipPath id="${clip}"><rect x="${n(el.x + dx)}" y="${n(el.y + dy)}" width="${n(el.width)}" height="${n(el.height)}" rx="8"/></clipPath>`;
  }
  const body = elements
    .map((el, i) => {
      const content = draw(el, scene.files);
      if (!content) {
        return '';
      }
      const [cx, cy] = centre(el);
      const turn = el.angle ? ` rotate(${n((el.angle * 180) / Math.PI)} ${n(cx)} ${n(cy)})` : '';
      const alpha = num(el.opacity, 100) < 100 ? ` opacity="${num(el.opacity, 100) / 100}"` : '';
      let out = `<g transform="translate(${n(el.x + dx)} ${n(el.y + dy)})${turn}" stroke-linecap="round" stroke-linejoin="round"${alpha}>${content}</g>`;
      const label = el.type === 'arrow' ? labels.get(el.id) : undefined;
      if (label) {
        // Leave a gap in the arrow where its label sits.
        const mask = `${uid}-m${i}`;
        defs +=
          `<mask id="${mask}" maskUnits="userSpaceOnUse" x="0" y="0" width="${n(width)}" height="${n(height)}"><rect width="${n(width)}" height="${n(height)}" fill="#fff"/>` +
          `<rect x="${n(label.x + dx - 4)}" y="${n(label.y + dy - 2)}" width="${n(label.width + 8)}" height="${n(label.height + 4)}" fill="#000"/></mask>`;
        out = `<g mask="url(#${mask})">${out}</g>`;
      }
      const owner = el.frameId ? frames.get(el.frameId) : undefined;
      return owner ? `<g clip-path="url(#${owner.clip})">${out}</g>` : out;
    })
    .join('');

  const usesHand = elements.some((el) => el.type === 'text' && (FONTS[num(el.fontFamily, 5)] ?? HAND_FONTS) === HAND_FONTS);
  const css = usesHand ? await handFont() : '';
  // Same dark-mode transform as Excalidraw itself.
  const dark = opts.dark ? ' style="filter:invert(93%) hue-rotate(180deg)"' : '';
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n(width)} ${n(height)}" width="${n(width)}" height="${n(height)}"${dark}>` +
    `<defs>${css ? `<style>${css}</style>` : ''}${defs}</defs>${body}</svg>`;
  return { svg };
}
