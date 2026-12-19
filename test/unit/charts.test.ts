// @vitest-environment happy-dom
import { beforeAll, describe, expect, it } from 'vitest';

type Charts = typeof import('../../src/webview/sheet/charts');
let charts: Charts;

beforeAll(async () => {
  const meta = document.createElement('meta');
  meta.name = 'docnext-config';
  meta.content = JSON.stringify({ kind: 'sheet', assets: '', lang: 'zh', appearance: {} });
  const app = document.createElement('div');
  app.id = 'app';
  document.head.append(meta);
  document.body.append(app);
  (globalThis as Record<string, unknown>).acquireVsCodeApi = () => ({
    postMessage: () => undefined,
    getState: () => undefined,
    setState: () => undefined,
  });
  charts = await import('../../src/webview/sheet/charts');
});

const at = (rows: string[][]) => (r: number, c: number) => rows[r]?.[c];

describe('chart range', () => {
  it('skips a title row and stops before the totals', () => {
    const rows = [['销售报表', '', ''], ['产品', '单价', '数量'], ['A', '10', '2'], ['B', '20', '3'], ['合计', '', '5'], ['', '', ''], ['完成率', '87%', '']];
    expect(charts.findTableRange(at(rows), 6, 2)).toEqual({ r0: 1, r1: 3 });
  });

  it('keeps everything when there is no header to find', () => {
    const rows = [['1', '2'], ['3', '4'], ['5', '6']];
    expect(charts.findTableRange(at(rows), 2, 1)).toEqual({ r0: 0, r1: 2 });
  });
});

describe('chart drawing', () => {
  const data = {
    labels: ['<b>a</b>', 'b', 'c'],
    series: [
      { name: 'x', values: [1, -2, 3], color: '' },
      { name: 'y', values: [4, 5, 6], color: '' },
    ],
  };

  it('uses round ticks that cover the data and zero', () => {
    expect(charts.niceTicks(0, 468459)).toEqual([0, 200000, 400000, 600000]);
    expect(charts.niceTicks(-3, 7)[0]).toBeLessThanOrEqual(-3);
    expect(charts.niceTicks(5, 5)).toContain(0);
    expect(charts.niceTicks(0, 0)).toEqual([0, 1]);
  });

  it('keeps a series colour when another one is hidden, and escapes labels', () => {
    const second = /fill="(#[0-9a-f]+)"/.exec(charts.renderChartSvg(data, 'bar', { hidden: new Set([0]) }))![1];
    const both = [...charts.renderChartSvg(data, 'bar').matchAll(/class="ch-bars"[^>]*fill="(#[0-9a-f]+)"/g)].map((m) => m[1]);
    expect(both[1]).toBe(second);
    expect(charts.renderChartSvg(data, 'bar')).not.toContain('<b>');
  });

  it('sums up small donut slices and keeps the total', () => {
    const labels = Array.from({ length: 12 }, (_, i) => `p${i}`);
    const many = { labels, series: [{ name: 's', values: labels.map((_, i) => i + 1), color: '' }] };
    const slices = charts.pieSlices(many, 0, false);
    expect(slices).toHaveLength(8);
    expect(slices.reduce((sum, s) => sum + s.value, 0)).toBe(78);
    expect(slices.reduce((sum, s) => sum + s.share, 0)).toBeCloseTo(1);
  });

  it('exports a self-contained file with a legend', () => {
    const { svg } = charts.exportChartSvg(data, 'line');
    expect(svg).not.toMatch(/currentColor|var\(/);
    expect(svg).toContain('>x</text>');
    expect(new DOMParser().parseFromString(svg, 'image/svg+xml').querySelector('parsererror')).toBeNull();
  });
});
