// @vitest-environment happy-dom
import { beforeAll, describe, expect, it } from 'vitest';

type Enhance = typeof import('../../src/webview/markdown/enhance');
type Shortcuts = typeof import('../../src/webview/shared/shortcuts');
let enhance: Enhance;
let shortcuts: Shortcuts;

beforeAll(async () => {
  const meta = document.createElement('meta');
  meta.name = 'docnext-config';
  meta.content = JSON.stringify({ kind: 'markdown', assets: '', lang: 'zh', appearance: {} });
  const app = document.createElement('div');
  app.id = 'app';
  document.head.append(meta);
  document.body.append(app);
  (globalThis as Record<string, unknown>).acquireVsCodeApi = () => ({
    postMessage: () => undefined,
    getState: () => undefined,
    setState: () => undefined,
  });
  enhance = await import('../../src/webview/markdown/enhance');
  shortcuts = await import('../../src/webview/shared/shortcuts');
});

function article(html: string): HTMLElement {
  const node = document.createElement('article');
  node.innerHTML = html;
  return node;
}

describe('code blocks and headings', () => {
  it('adds tools once, names the language, and leaves diagrams alone', () => {
    const a = article(
      '<pre><code class="language-ts">let x</code></pre><pre><code>plain</code></pre><div class="md-diagram"><pre>src</pre></div>',
    );
    enhance.decorateCodeBlocks(a);
    enhance.decorateCodeBlocks(a);
    expect(a.querySelectorAll('.md-code-tools')).toHaveLength(2);
    expect([...a.querySelectorAll('.md-code-lang')].map((n) => n.textContent)).toEqual(['TypeScript']);
    expect(a.querySelector('.md-diagram .md-code-tools')).toBeNull();
  });

  it('adds heading links that the export copy and heading text do not include', () => {
    const a = article('<h2 id="a b">Title <code>x</code></h2><p>text</p>');
    enhance.decorateHeadings(a);
    enhance.decorateHeadings(a);
    expect(a.querySelectorAll('.md-anchor')).toHaveLength(1);
    expect(enhance.headingText(a.querySelector('h2')!)).toBe('Title x');
    const copy = a.cloneNode(true) as HTMLElement;
    enhance.stripChrome(copy);
    expect(copy.innerHTML).toBe('<h2 id="a b">Title <code>x</code></h2><p>text</p>');
  });
});

describe('breadcrumb', () => {
  const toc = [
    { id: 'top', level: 1, text: 'Top' },
    { id: 'a', level: 2, text: 'A' },
    { id: 'a1', level: 3, text: 'A1' },
    { id: 'b', level: 2, text: 'B' },
    { id: 'b1', level: 3, text: 'B1' },
    { id: 'b1x', level: 4, text: 'B1x' },
    { id: 'b1x5', level: 5, text: 'B1x5' },
  ];

  it('follows the chain of parent headings', () => {
    expect(enhance.headingPath(toc, 'b1').map((c) => c.id)).toEqual(['top', 'b', 'b1']);
    expect(enhance.headingPath(toc, 'a').map((c) => c.id)).toEqual(['top', 'a']);
    expect(enhance.headingPath(toc, undefined)).toEqual([]);
  });

  it('shortens deep paths and jumps on click', () => {
    const jumped: string[] = [];
    const crumbs = enhance.createBreadcrumb((id) => jumped.push(id));
    crumbs.update(enhance.headingPath(toc, 'b1x5'));
    const parts = [...crumbs.node.querySelectorAll('.dv-crumb')].map((n) => n.textContent);
    expect(parts).toEqual(['Top', '…', 'B1x', 'B1x5']);
    expect(crumbs.node.querySelector('[aria-current]')?.textContent).toBe('B1x5');
    crumbs.node.querySelector<HTMLButtonElement>('.dv-crumb-link')!.click();
    expect(jumped).toEqual(['top']);
    crumbs.update([]);
    expect(crumbs.node.hidden).toBe(true);
  });
});

describe('shortcut keys', () => {
  it('lists a shortcut once however it is written', () => {
    const button = document.createElement('button');
    button.className = 'dv-find-toggle';
    document.body.append(button);
    shortcuts.openShortcuts();
    const rows = [...document.querySelectorAll('.dv-shortcuts-row')].map((r) => r.textContent);
    expect(rows.filter((r) => r?.startsWith('查找'))).toHaveLength(1);
    document.querySelector<HTMLButtonElement>('.dv-modal-head .dv-icon-btn')!.click();
    button.remove();
  });

  it('splits written shortcuts into keys', () => {
    expect(shortcuts.keyParts('Ctrl+Shift+K')).toEqual(['Ctrl', 'Shift', 'K']);
    expect(shortcuts.keyParts('⇧⌘K')).toEqual(['⇧', '⌘', 'K']);
    expect(shortcuts.keyParts('Cmd+F')).toEqual(['⌘', 'F']);
    expect(shortcuts.keyParts('?')).toEqual(['?']);
    expect(shortcuts.keyParts('F5')).toEqual(['F5']);
    expect(shortcuts.keyParts('⌥Esc')).toEqual(['⌥', 'Esc']);
  });
});
