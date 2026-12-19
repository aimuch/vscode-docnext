// @vitest-environment happy-dom
import { beforeAll, describe, expect, it } from 'vitest';
import type { WebviewConfig } from '../../src/common/protocol';
import { fuzzyScore } from '../../src/webview/shared/fuzzy';
import { splitShortcut } from '../../src/webview/shared/tooltip';

type Ui = typeof import('../../src/webview/shared/ui');
type Palette = typeof import('../../src/webview/shared/palette');
let ui: Ui;
let palette: Palette;

beforeAll(async () => {
  const meta = document.createElement('meta');
  meta.name = 'docnext-config';
  meta.content = JSON.stringify({ kind: 'sheet', assets: '/dist/webview', lang: 'zh', appearance: {} } as unknown as WebviewConfig);
  const app = document.createElement('div');
  app.id = 'app';
  document.head.append(meta);
  document.body.append(app);
  let state: unknown;
  (globalThis as Record<string, unknown>).acquireVsCodeApi = () => ({
    postMessage: () => undefined,
    getState: () => state,
    setState: (next: unknown) => (state = next),
  });
  palette = await import('../../src/webview/shared/palette');
  ui = await import('../../src/webview/shared/ui');
});

const labels = () => [...document.querySelectorAll('.dv-pal-label')].map((n) => n.textContent);
const input = () => document.querySelector<HTMLInputElement>('.dv-pal-input')!;
const type = (text: string) => {
  input().value = text;
  input().dispatchEvent(new Event('input', { bubbles: true }));
};
const key = (name: string) => input().dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }));

describe('fuzzyScore', () => {
  it('ranks whole-word starts over substrings over scattered letters', () => {
    const start = fuzzyScore('Export PNG', 'export');
    const word = fuzzyScore('Quick export', 'export');
    const inner = fuzzyScore('Reexported', 'export');
    const loose = fuzzyScore('Export PNG', 'epng');
    expect(start).toBeGreaterThan(word);
    expect(word).toBeGreaterThan(inner);
    expect(inner).toBeGreaterThan(loose);
    expect(loose).toBeGreaterThan(0);
  });

  it('needs every typed word and works for Chinese', () => {
    expect(fuzzyScore('导出 HTML', 'html 导出')).toBeGreaterThan(0);
    expect(fuzzyScore('导出 HTML', '导出 pdf')).toBe(0);
    expect(fuzzyScore('可视化图表', '图表')).toBeGreaterThan(0);
  });
});

describe('splitShortcut', () => {
  it('separates real shortcuts and leaves other brackets alone', () => {
    expect(splitShortcut('查找 (Ctrl+F)')).toEqual({ label: '查找', keys: 'Ctrl+F' });
    expect(splitShortcut('适应窗口（0）')).toEqual({ label: '适应窗口', keys: '0' });
    expect(splitShortcut('幻灯片演示 (F5)')).toEqual({ label: '幻灯片演示', keys: 'F5' });
    expect(splitShortcut('导出高清 PNG (2×)')).toEqual({ label: '导出高清 PNG (2×)' });
    expect(splitShortcut('从右到左（RTL）')).toEqual({ label: '从右到左（RTL）' });
  });
});

describe('quick actions', () => {
  it('lists toolbar buttons, menu items, options and document actions, then runs one', () => {
    const ran: string[] = [];
    let option = false;
    const disabled = ui.iconButton('undo', '撤销', () => ran.push('undo'));
    disabled.disabled = true;
    const bar = ui.customToolbar({
      slots: [
        { id: 'find', nodes: [ui.iconButton('search', '查找 (Ctrl+F)', () => ran.push('find')), disabled] },
        { id: 'actions', nodes: [ui.moreMenu('转换', [{ label: '转为 CSV', onClick: () => ran.push('csv') }, '-', { label: '隐藏项', visible: () => false, onClick: () => undefined }])] },
      ],
      documentActions: [{ id: 'chart', label: '可视化图表', icon: 'chart', onClick: () => ran.push('chart') }],
      documentOptions: [{ label: '高亮', checked: () => option, onChange: (on) => (option = on) }],
    });
    document.body.append(bar.node);

    palette.openPalette();
    expect(labels()).toEqual(expect.arrayContaining(['查找', '转为 CSV', '可视化图表', '高亮']));
    expect(labels()).not.toContain('撤销');
    expect(labels()).not.toContain('隐藏项');

    type('csv');
    expect(labels()).toEqual(['转为 CSV']);
    key('Enter');
    expect(ran).toEqual(['csv']);
    expect(document.querySelector<HTMLElement>('.dv-pal-backdrop')!.hidden).toBe(true);

    // The last action leads the list next time.
    palette.openPalette();
    expect(labels()[0]).toBe('转为 CSV');
    type('高亮');
    key('Enter');
    expect(option).toBe(true);

    palette.openPalette();
    type('zzzz');
    expect(labels()).toEqual([]);
    expect(document.querySelector('.dv-pal-empty')).not.toBeNull();
    key('Enter');
    expect(ran).toEqual(['csv']);
    palette.closePalette();
    bar.dispose();
  });

  it('moves with the arrow keys, wraps, and shows headings only while searching', () => {
    const jumped: string[] = [];
    const remove = palette.addPaletteProvider(() => [
      { id: 'a', label: 'Alpha', group: 'G', run: () => jumped.push('a') },
      { id: 'b', label: 'Beta', group: 'G', run: () => jumped.push('b') },
      { id: 'h', label: 'Heading', group: 'H', searchOnly: true, run: () => jumped.push('h') },
    ]);
    palette.openPalette();
    expect(labels()).toEqual(['Alpha', 'Beta']);
    key('ArrowUp');
    key('Enter');
    expect(jumped).toEqual(['b']);
    palette.openPalette();
    type('head');
    key('Enter');
    expect(jumped).toEqual(['b', 'h']);
    remove();
  });
});
