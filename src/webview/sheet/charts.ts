// Zero-dependency SVG charts (bar / line / donut / scatter) for CSV, Excel & JSONL.
// Colours are a fixed order checked for colour-blind separation on both the light and the dark
// surface; a series keeps its colour when others are switched off.
import type { Cell } from '../../common/protocol';
import { el, post, t } from '../shared/api';
import { icons, type IconName } from '../shared/icons';
import { openAccessibleModal } from '../shared/modal';
import { segmented } from '../shared/ui';
import { numericValue } from './view';

export type ChartKind = 'bar' | 'line' | 'pie' | 'scatter';

export interface ChartDataset {
  labels: string[];
  series: { name: string; values: number[]; color: string }[];
}

const LIGHT = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647'];
const DARK = ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23', '#9887ef', '#eb6263'];
const MAX_SERIES = LIGHT.length;
/** Donut slices; the rest is summed up as "Other". */
const MAX_SLICES = 7;

const WIDTH = 660;
const HEIGHT = 340;

const cellStr = (c: Cell | undefined): string => (c == null ? '' : typeof c === 'string' ? c : c.v).trim();

function escXml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const TOTAL_RE = /^(合计|总计|小计|total|grand total|subtotal|sum)$/i;

/**
 * The table inside a whole sheet: skips title rows above the header and stops at the first
 * empty row or the totals, which would dwarf the rows they add up.
 */
export function findTableRange(
  cellAt: (r: number, c: number) => Cell | undefined,
  r1: number,
  c1: number,
): { r0: number; r1: number } {
  const filled = (r: number) => {
    let n = 0;
    for (let c = 0; c <= c1; c++) if (cellStr(cellAt(r, c))) n++;
    return n;
  };
  const numbers = (r: number) => {
    let n = 0;
    for (let c = 0; c <= c1; c++) if (numericValue(cellAt(r, c)) !== undefined) n++;
    return n;
  };
  let r0 = 0;
  for (let r = 0; r < Math.min(10, r1); r++) {
    if (filled(r) >= 2 && numbers(r) === 0 && numbers(r + 1) > 0) {
      r0 = r;
      break;
    }
  }
  let end = r0;
  while (end < r1 && filled(end + 1) > 0 && !(end > r0 + 1 && TOTAL_RE.test(cellStr(cellAt(end + 1, 0))))) {
    end++;
  }
  return end > r0 ? { r0, r1: end } : { r0: 0, r1 };
}

/** Extracts labels & numeric series from a rectangular cell selection `[r0..r1] x [c0..c1]`. */
export function extractChartDataset(
  cellAt: (r: number, c: number) => Cell | undefined,
  r0: number,
  c0: number,
  r1: number,
  c1: number,
  maxPoints = 120,
): ChartDataset | undefined {
  const endR = Math.min(r1, r0 + maxPoints);
  const colCount = c1 - c0 + 1;
  if (endR < r0 || colCount < 1) {
    return undefined;
  }

  // Detect whether r0 is a header row (mostly non-numeric while r0+1 has numbers).
  let hasHeader = false;
  if (endR > r0) {
    let r0Num = 0;
    let r1Num = 0;
    for (let c = c0; c <= c1; c++) {
      if (numericValue(cellAt(r0, c)) !== undefined) r0Num++;
      if (numericValue(cellAt(r0 + 1, c)) !== undefined) r1Num++;
    }
    hasHeader = r1Num > 0 && r0Num === 0;
  }

  const dataStartR = hasHeader ? r0 + 1 : r0;
  if (dataStartR > endR) {
    return undefined;
  }

  // Decide if first column is labels (non-numeric or multi-column where col 0 is category).
  let firstColNum = 0;
  let firstColNonEmpty = 0;
  for (let r = dataStartR; r <= endR; r++) {
    const v = cellStr(cellAt(r, c0));
    if (!v) continue;
    firstColNonEmpty++;
    if (numericValue(cellAt(r, c0)) !== undefined) firstColNum++;
  }
  const useFirstAsLabel = colCount >= 2 && (firstColNum === 0 || firstColNum < firstColNonEmpty * 0.5 || hasHeader);
  const seriesStartC = useFirstAsLabel ? c0 + 1 : c0;

  const labels: string[] = [];
  for (let r = dataStartR; r <= endR; r++) {
    labels.push(useFirstAsLabel ? cellStr(cellAt(r, c0)) || `#${r - dataStartR + 1}` : `#${r - dataStartR + 1}`);
  }

  const series: ChartDataset['series'] = [];
  for (let c = seriesStartC; c <= c1 && series.length < MAX_SERIES; c++) {
    const values: number[] = [];
    let validCount = 0;
    for (let r = dataStartR; r <= endR; r++) {
      const n = numericValue(cellAt(r, c));
      if (n !== undefined && Number.isFinite(n)) {
        values.push(n);
        validCount++;
      } else {
        values.push(0);
      }
    }
    if (validCount > 0) {
      const name = (hasHeader && cellStr(cellAt(r0, c))) || t('sheetChartSeries', series.length + 1);
      series.push({ name, values, color: LIGHT[series.length] });
    }
  }

  return series.length > 0 && labels.length > 0 ? { labels, series } : undefined;
}

// ---------------------------------------------------------------- scales & text

/** Round axis steps (1, 2, 2.5 or 5 × 10ⁿ) covering the values and zero. */
export function niceTicks(min: number, max: number, count = 4): number[] {
  const lo = Math.min(0, min);
  const hi = Math.max(0, max);
  if (lo === hi) {
    return [0, 1];
  }
  const rough = (hi - lo) / count;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].find((m) => m * power >= rough * 0.999)! * power;
  const ticks: number[] = [];
  for (let i = Math.floor(lo / step); i <= Math.ceil(hi / step - 1e-9); i++) {
    ticks.push(Number((i * step).toPrecision(12)));
  }
  return ticks;
}

const full = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });

/** One style per axis: in full below 10,000, compact above. */
function tickFormat(ticks: number[]): (v: number) => string {
  const top = Math.max(...ticks.map(Math.abs));
  const unit = top >= 1e9 ? [1e9, 'B'] : top >= 1e6 ? [1e6, 'M'] : top >= 1e4 ? [1e3, 'K'] : undefined;
  return (v) => (unit && v ? `${full.format(v / (unit[0] as number))}${unit[1]}` : full.format(v));
}

/** Approximate width at 11px, CJK-aware. */
function textWidth(s: string): number {
  let w = 0;
  for (const ch of s) w += ch.charCodeAt(0) > 0x2e7f ? 11.5 : 6.3;
  return w;
}

function fitText(s: string, width: number): string {
  if (textWidth(s) <= width) {
    return s;
  }
  let out = '';
  for (const ch of s) {
    if (textWidth(`${out}${ch}…`) > width) break;
    out += ch;
  }
  return `${out}…`;
}

// ---------------------------------------------------------------- drawing

interface RenderOptions {
  width?: number;
  height?: number;
  dark?: boolean;
  hidden?: ReadonlySet<number>;
}

interface Plot {
  left: number;
  top: number;
  step: number;
  height: number;
}

interface Slice {
  label: string;
  value: number;
  share: number;
  color: string;
}

export function pieSlices(data: ChartDataset, seriesIndex: number, dark: boolean): Slice[] {
  const palette = dark ? DARK : LIGHT;
  const parts = data.labels
    .map((label, i) => ({ label, value: Math.max(0, data.series[seriesIndex].values[i]) }))
    .filter((p) => p.value > 0)
    .sort((a, b) => b.value - a.value);
  const total = parts.reduce((sum, p) => sum + p.value, 0) || 1;
  const shown = parts.length > MAX_SLICES + 1 ? parts.slice(0, MAX_SLICES) : parts;
  const rest = parts.slice(shown.length).reduce((sum, p) => sum + p.value, 0);
  const slices = shown.map((p, i) => ({ ...p, share: p.value / total, color: palette[i] }));
  if (rest > 0) {
    slices.push({ label: t('sheetChartOther'), value: rest, share: rest / total, color: dark ? '#7d7d7d' : '#9a9a9a' });
  }
  return slices;
}

const markerPath = (shape: number, x: number, y: number, r: number): string => {
  switch (shape % 4) {
    case 1:
      return `M${x - r} ${y - r}h${2 * r}v${2 * r}h${-2 * r}z`;
    case 2:
      return `M${x} ${y - r * 1.2}l${r * 1.2} ${r * 2.1}h${-r * 2.4}z`;
    case 3:
      return `M${x} ${y - r * 1.3}l${r * 1.3} ${r * 1.3}l${-r * 1.3} ${r * 1.3}l${-r * 1.3} ${-r * 1.3}z`;
    default:
      return `M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0z`;
  }
};

/** A column with a rounded data end and a square base. */
function barPath(x: number, w: number, base: number, end: number): string {
  const r = Math.min(4, w / 2, Math.abs(base - end));
  const s = end <= base ? 1 : -1;
  return `M${x.toFixed(1)} ${base.toFixed(1)}V${(end + s * r).toFixed(1)}q0 ${-s * r} ${r} ${-s * r}h${(w - 2 * r).toFixed(1)}q${r} 0 ${r} ${s * r}V${base.toFixed(1)}z`;
}

function draw(data: ChartDataset, kind: ChartKind, opts: RenderOptions): { svg: string; plot?: Plot } {
  const { width = WIDTH, height = HEIGHT, dark = false, hidden } = opts;
  const palette = dark ? DARK : LIGHT;
  const surface = 'var(--dv-chart-surface, #ffffff)';
  const visible = data.series.map((s, index) => ({ ...s, index, color: palette[index] })).filter((s) => !hidden?.has(s.index));
  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" style="font-family:system-ui,-apple-system,sans-serif;font-size:11px">`,
  ];
  const done = (plot?: Plot) => ({ svg: `${parts.join('')}</svg>`, plot });
  if (!visible.length) {
    return done();
  }

  if (kind === 'pie') {
    const slices = pieSlices(data, visible[0].index, dark);
    const cx = width * 0.29;
    const cy = height / 2;
    const r = Math.min(width * 0.21, height * 0.42);
    const ring = r * 0.34;
    const mid = r - ring / 2;
    const around = 2 * Math.PI * mid;
    let offset = 0;
    slices.forEach((s, i) => {
      const gap = slices.length > 1 ? Math.min(2, s.share * around * 0.4) : 0;
      parts.push(
        `<circle class="ch-slice" data-i="${i}" cx="${cx}" cy="${cy}" r="${mid.toFixed(1)}" fill="none" stroke="${s.color}" stroke-width="${ring.toFixed(1)}" stroke-dasharray="${(s.share * around - gap).toFixed(2)} ${around.toFixed(2)}" stroke-dashoffset="${(-offset * around).toFixed(2)}" transform="rotate(-90 ${cx} ${cy})"/>`,
      );
      offset += s.share;
    });
    const total = slices.reduce((sum, s) => sum + s.value, 0);
    parts.push(
      `<text x="${cx}" y="${cy + 3}" text-anchor="middle" fill="currentColor" font-size="20" font-weight="600">${escXml(total >= 1e4 ? tickFormat([total])(total) : full.format(total))}</text>`,
      `<text x="${cx}" y="${cy + 20}" text-anchor="middle" fill="currentColor" opacity="0.65">${escXml(fitText(visible[0].name, r))}</text>`,
    );
    const rowH = 26;
    const lx = width * 0.58;
    const ly = cy - (slices.length * rowH) / 2 + rowH / 2;
    slices.forEach((s, i) => {
      const y = ly + i * rowH;
      parts.push(
        `<rect x="${lx.toFixed(1)}" y="${(y - 5).toFixed(1)}" width="10" height="10" rx="3" fill="${s.color}"/>`,
        `<text x="${(lx + 18).toFixed(1)}" y="${(y + 4).toFixed(1)}" fill="currentColor">${escXml(fitText(s.label, width - lx - 100))}</text>`,
        `<text x="${width - 24}" y="${(y + 4).toFixed(1)}" text-anchor="end" fill="currentColor" opacity="0.7">${(s.share * 100).toFixed(1)}%</text>`,
      );
    });
    return done();
  }

  const values = visible.flatMap((s) => s.values);
  const ticks = niceTicks(Math.min(...values), Math.max(...values));
  const format = tickFormat(ticks);
  const lo = ticks[0];
  const hi = ticks[ticks.length - 1];
  const left = Math.ceil(Math.max(...ticks.map((v) => textWidth(format(v))))) + 18;
  const top = 14;
  const plotW = width - left - 12;
  const plotH = height - top - 34;
  const yOf = (v: number) => top + plotH - ((v - lo) / (hi - lo)) * plotH;

  for (const v of ticks) {
    const y = yOf(v).toFixed(1);
    parts.push(
      `<line x1="${left}" y1="${y}" x2="${width - 12}" y2="${y}" stroke="currentColor" stroke-opacity="${v === 0 ? 0.28 : 0.1}"/>`,
      `<text x="${left - 10}" y="${(yOf(v) + 4).toFixed(1)}" text-anchor="end" fill="currentColor" opacity="0.65">${escXml(format(v))}</text>`,
    );
  }

  const n = data.labels.length;
  const step = plotW / n;
  const xOf = (i: number) => left + step * (i + 0.5);
  const widest = Math.min(84, Math.max(...data.labels.map(textWidth)));
  const stride = Math.max(1, Math.ceil(Math.min(widest + 10, 94) / step));
  for (let i = 0; i < n; i += stride) {
    parts.push(
      `<text x="${xOf(i).toFixed(1)}" y="${height - 12}" text-anchor="middle" fill="currentColor" opacity="0.65">${escXml(fitText(data.labels[i], Math.max(30, step * stride - 8)))}</text>`,
    );
  }

  const zero = yOf(0);
  if (kind === 'bar') {
    const gap = step > 12 * visible.length ? 2 : 0.5;
    const barW = Math.max(1, Math.min(24, (step * 0.72 - gap * (visible.length - 1)) / visible.length));
    const groupW = barW * visible.length + gap * (visible.length - 1);
    visible.forEach((s, k) => {
      const d = s.values
        .map((v, i) => (v ? barPath(xOf(i) - groupW / 2 + k * (barW + gap), barW, zero, yOf(v)) : ''))
        .join('');
      parts.push(`<path class="ch-bars" d="${d}" fill="${s.color}" style="transform-origin:0 ${zero.toFixed(1)}px"/>`);
    });
  } else if (kind === 'line') {
    const points = visible.map((s) => s.values.map((v, i) => `${xOf(i).toFixed(1)} ${yOf(v).toFixed(1)}`));
    if (visible.length === 1) {
      parts.push(
        `<path d="M${xOf(0).toFixed(1)} ${zero.toFixed(1)}L${points[0].join('L')}L${xOf(n - 1).toFixed(1)} ${zero.toFixed(1)}z" fill="${visible[0].color}" fill-opacity="0.1"/>`,
      );
    }
    visible.forEach((s, k) => {
      parts.push(
        `<path class="ch-line" pathLength="1" d="M${points[k].join('L')}" fill="none" stroke="${s.color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`,
      );
      if (n <= 24) {
        const dots = s.values.map((v, i) => markerPath(0, +xOf(i).toFixed(1), +yOf(v).toFixed(1), 4)).join('');
        parts.push(`<path d="${dots}" fill="${s.color}" stroke="${surface}" stroke-width="2"/>`);
      }
    });
  } else {
    // Series are told apart by shape as well as colour: scattered marks have no fixed neighbours.
    visible.forEach((s) => {
      const dots = s.values.map((v, i) => markerPath(s.index, +xOf(i).toFixed(1), +yOf(v).toFixed(1), 4.5)).join('');
      parts.push(`<path d="${dots}" fill="${s.color}" stroke="${surface}" stroke-width="1.5"/>`);
    });
  }
  return done({ left, top, step, height: plotH });
}

/** The chart as it appears in the dialog, without its legend. */
export function renderChartSvg(data: ChartDataset, kind: ChartKind, opts: RenderOptions = {}): string {
  return draw(data, kind, opts).svg;
}

const EXPORT_INK = '#262626';

/** Standalone chart on white, with a legend, for files and for the AI assistant. */
export function exportChartSvg(data: ChartDataset, kind: ChartKind, hidden?: ReadonlySet<number>): { svg: string; height: number } {
  const chart = renderChartSvg(data, kind, { hidden });
  const visible = data.series.map((s, i) => ({ name: s.name, i })).filter((s) => !hidden?.has(s.i));
  const rows: string[] = [];
  let x = 20;
  let y = 22;
  if (kind !== 'pie' && visible.length > 1) {
    for (const s of visible) {
      const name = fitText(s.name, 180);
      const w = 16 + textWidth(name) + 18;
      if (x + w > WIDTH - 10 && x > 20) {
        x = 20;
        y += 20;
      }
      rows.push(
        `<path d="${markerPath(kind === 'scatter' ? s.i : 1, x + 5, y - 4, 4.5)}" fill="${LIGHT[s.i]}"/><text x="${x + 16}" y="${y}" fill="currentColor">${escXml(name)}</text>`,
      );
      x += w;
    }
  }
  const head = rows.length ? y + 12 : 0;
  const height = HEIGHT + head;
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${WIDTH} ${height}" width="${WIDTH}" height="${height}" style="font-family:system-ui,-apple-system,sans-serif;font-size:11px"><rect width="100%" height="100%" fill="#ffffff"/>${rows.join('')}` +
    chart.replace('<svg ', `<svg y="${head}" `) +
    '</svg>';
  return {
    svg: svg.replace(/currentColor/g, EXPORT_INK).replace(/var\(--dv-chart-surface,\s*#ffffff\)/g, '#ffffff'),
    height,
  };
}

async function svgToPng(svg: string, width: number, height: number): Promise<{ bytes: Uint8Array; dataUrl: string }> {
  const img = new Image();
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error('Chart rasterisation failed'));
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  });
  const canvas = document.createElement('canvas');
  canvas.width = width * 2;
  canvas.height = height * 2;
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('PNG encode failed'))), 'image/png');
  });
  return { bytes: new Uint8Array(await blob.arrayBuffer()), dataUrl: canvas.toDataURL('image/png') };
}

// ---------------------------------------------------------------- dialog

const SVG_NS = 'http://www.w3.org/2000/svg';

export function openChartModal(
  dataset: ChartDataset,
  opts: { onAiExplain?: (summary: string, imageDataUrl?: string) => void } = {},
): void {
  type View = ChartKind | 'table';
  const dark = document.body.classList.contains('dv-dark');
  const palette = dark ? DARK : LIGHT;
  const hidden = new Set<number>();
  let view: View = 'bar';
  /** Last real chart, which exports use while the table is shown. */
  let kind: ChartKind = 'bar';
  let plot: Plot | undefined;
  let active = -1;

  const chartBox = el('div', { class: 'sheet-chart-canvas' });
  const tip = el('div', { class: 'sheet-chart-tip' });
  tip.hidden = true;
  const stage = el('div', { class: 'sheet-chart-stage' }, [chartBox, tip]);
  stage.tabIndex = 0;
  stage.setAttribute('role', 'group');
  stage.setAttribute('aria-label', t('sheetChart').replace(/…$/, ''));

  // ---- legend: click to show or hide a series
  const legend = el('div', { class: 'sheet-chart-legend' });
  const legendButtons = dataset.series.map((s, i) => {
    const swatch = el('span', { class: 'sheet-chart-swatch' });
    swatch.style.background = palette[i];
    const b = el('button', { class: 'sheet-chart-key' }, [swatch, el('span', { text: s.name })]);
    b.type = 'button';
    b.addEventListener('click', () => {
      if (kind === 'pie') {
        // A donut shows one series: choose it.
        dataset.series.forEach((_, k) => (k === i ? hidden.delete(k) : hidden.add(k)));
      } else if (hidden.has(i)) {
        hidden.delete(i);
      } else if (hidden.size < dataset.series.length - 1) {
        hidden.add(i);
      }
      render(false);
    });
    return b;
  });
  legend.append(...legendButtons);
  legend.hidden = dataset.series.length < 2;

  const firstVisible = () => dataset.series.findIndex((_, i) => !hidden.has(i));

  const tipRow = (color: string, value: string, name: string) => {
    const key = el('span', { class: 'sheet-chart-tip-key' });
    key.style.background = color;
    return el('div', { class: 'sheet-chart-tip-row' }, [key, el('span', { text: name }), el('b', { text: value })]);
  };

  const hideTip = () => {
    tip.hidden = true;
    active = -1;
    chartBox.querySelector('.ch-cursor')?.remove();
    chartBox.querySelectorAll('.ch-dim').forEach((n) => n.classList.remove('ch-dim'));
  };

  /** `x`, `y` in chart units. */
  const placeTip = (x: number, y: number) => {
    tip.hidden = false;
    const svg = chartBox.querySelector('svg')!.getBoundingClientRect();
    const host = stage.getBoundingClientRect();
    const scale = svg.width / WIDTH;
    const px = svg.left - host.left + x * scale;
    const flip = px + tip.offsetWidth + 18 > host.width;
    tip.style.left = `${Math.max(4, flip ? px - tip.offsetWidth - 14 : px + 14)}px`;
    tip.style.top = `${Math.max(4, svg.top - host.top + y * scale)}px`;
  };

  const showPoint = (i: number) => {
    const svg = chartBox.querySelector('svg');
    if (!plot || !svg || i === active) {
      return;
    }
    active = i;
    let cursor = svg.querySelector<SVGRectElement>('.ch-cursor');
    if (!cursor) {
      cursor = document.createElementNS(SVG_NS, 'rect');
      cursor.setAttribute('class', 'ch-cursor');
      svg.prepend(cursor);
    }
    const x = plot.left + plot.step * i;
    const band = kind === 'bar';
    cursor.setAttribute('x', String(band ? x : x + plot.step / 2 - 0.5));
    cursor.setAttribute('y', String(plot.top));
    cursor.setAttribute('width', String(band ? plot.step : 1));
    cursor.setAttribute('height', String(plot.height));
    cursor.setAttribute('rx', band ? '4' : '0');
    cursor.classList.toggle('ch-cursor-line', !band);
    tip.replaceChildren(
      el('div', { class: 'sheet-chart-tip-title', text: dataset.labels[i] }),
      ...dataset.series.flatMap((s, k) => (hidden.has(k) ? [] : [tipRow(palette[k], full.format(s.values[i]), s.name)])),
    );
    placeTip(x + plot.step / 2, plot.top + 6);
  };

  const showSlice = (i: number) => {
    const slice = pieSlices(dataset, firstVisible(), dark)[i];
    if (!slice || i === active) {
      return;
    }
    active = i;
    chartBox.querySelectorAll<SVGElement>('.ch-slice').forEach((n) => n.classList.toggle('ch-dim', n.dataset.i !== String(i)));
    tip.replaceChildren(
      el('div', { class: 'sheet-chart-tip-title', text: slice.label }),
      tipRow(slice.color, full.format(slice.value), `${(slice.share * 100).toFixed(1)}%`),
    );
    placeTip(WIDTH * 0.29, HEIGHT / 2 + 34);
  };

  stage.addEventListener('pointermove', (e) => {
    if (view === 'table') {
      return;
    }
    if (kind === 'pie') {
      const slice = (e.target as Element).closest<SVGElement>('.ch-slice');
      if (slice) showSlice(Number(slice.dataset.i));
      else hideTip();
      return;
    }
    const svg = chartBox.querySelector('svg')?.getBoundingClientRect();
    if (!svg || !plot) {
      return;
    }
    const i = Math.floor((((e.clientX - svg.left) / svg.width) * WIDTH - plot.left) / plot.step);
    if (i >= 0 && i < dataset.labels.length) showPoint(i);
    else hideTip();
  });
  stage.addEventListener('pointerleave', hideTip);
  stage.addEventListener('blur', hideTip);
  stage.addEventListener('keydown', (e) => {
    const move = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!move || view === 'table') {
      return;
    }
    e.preventDefault();
    const count = kind === 'pie' ? pieSlices(dataset, firstVisible(), dark).length : dataset.labels.length;
    const next = active < 0 ? (move > 0 ? 0 : count - 1) : Math.max(0, Math.min(count - 1, active + move));
    (kind === 'pie' ? showSlice : showPoint)(next);
  });

  const buildTable = () => {
    const shown = dataset.series.filter((_, i) => !hidden.has(i));
    const head = el('tr', {}, [el('th'), ...shown.map((s) => el('th', { text: s.name }))]);
    const rows = dataset.labels.map((label, i) =>
      el('tr', {}, [el('th', { text: label }), ...shown.map((s) => el('td', { text: full.format(s.values[i]) }))]),
    );
    return el('div', { class: 'sheet-chart-table' }, [el('table', {}, [el('thead', {}, [head]), el('tbody', {}, rows)])]);
  };

  function render(enter: boolean): void {
    hideTip();
    if (kind === 'pie' && view === 'pie') {
      const keep = firstVisible();
      dataset.series.forEach((_, i) => i !== keep && hidden.add(i));
    }
    legendButtons.forEach((b, i) => b.setAttribute('aria-pressed', String(!hidden.has(i))));
    legendButtons.forEach((b, i) => {
      const swatch = b.firstElementChild as HTMLElement;
      swatch.dataset.shape = kind === 'scatter' ? String(i % 4) : '';
    });
    if (view === 'table') {
      plot = undefined;
      chartBox.replaceChildren(buildTable());
      return;
    }
    const drawn = draw(dataset, kind, { dark, hidden });
    plot = drawn.plot;
    chartBox.innerHTML = drawn.svg;
    chartBox.classList.toggle('ch-enter', enter);
  }

  const kindSeg = segmented<View>(
    t('sheetChart'),
    [
      ['bar', t('sheetChartBar')],
      ['line', t('sheetChartLine')],
      ['pie', t('sheetChartPie')],
      ['scatter', t('sheetChartScatter')],
      ['table', t('sheetChartTable')],
    ],
    view,
    (next) => {
      const wasPie = kind === 'pie';
      view = next;
      if (next !== 'table') {
        kind = next;
        if (wasPie && next !== 'pie') {
          hidden.clear();
        }
      }
      render(true);
    },
  );

  // ---- actions
  let closeModal: () => void = () => undefined;
  const action = (icon: IconName, label: string, onClick: () => void, primary = false) => {
    const b = el('button', { class: `dv-btn ${primary ? 'dv-btn-primary' : 'dv-btn-outline'}` });
    b.type = 'button';
    b.innerHTML = icons[icon];
    b.append(el('span', { text: label }));
    b.addEventListener('click', onClick);
    return b;
  };
  const toPng = () => {
    const { svg, height } = exportChartSvg(dataset, kind, hidden);
    return svgToPng(svg, WIDTH, height);
  };

  const footer = [
    action('export', t('mdExportSvg'), () =>
      post({ type: 'saveTextExport', ext: 'svg', suffix: '-chart', content: exportChartSvg(dataset, kind, hidden).svg }),
    ),
    action('export', t('mdExportPng'), () => {
      void toPng().then(({ bytes }) => post({ type: 'saveBytesExport', ext: 'png', suffix: '-chart', bytes }));
    }),
  ];
  if (opts.onAiExplain) {
    footer.push(
      action(
        'sparkle',
        t('sheetChartAiAnalyze'),
        () => {
          const shown = dataset.series.filter((_, i) => !hidden.has(i));
          const summary = [
            `Chart type: ${kind}`,
            `Labels (${dataset.labels.length}): ${dataset.labels.slice(0, 30).join(', ')}`,
            ...shown.map((s) => `${s.name}: ${s.values.slice(0, 30).join(', ')}`),
          ].join('\n');
          void toPng()
            .then(({ dataUrl }) => dataUrl)
            .catch(() => undefined)
            .then((dataUrl) => {
              closeModal();
              opts.onAiExplain?.(summary, dataUrl);
            });
        },
        true,
      ),
    );
  }

  render(true);
  closeModal = openAccessibleModal({
    id: 'sheetChartModal',
    title: t('sheetChart').replace(/…$/, ''),
    width: 'min(760px, 94vw)',
    headExtra: [kindSeg.node],
    body: [legend, stage],
    footer,
  }).close;
}
