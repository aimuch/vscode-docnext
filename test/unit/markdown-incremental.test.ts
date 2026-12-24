import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { diffSegments, IncrementalMarkdown } from '../../src/host/markdown/incremental';
import { MarkdownRenderer } from '../../src/host/markdown/renderer';
import { MarkdownPreviewSession, textEdit } from '../../src/host/markdown/session';

const root = join(__dirname, '..', '..');
const full = new MarkdownRenderer();

function joined(inc: IncrementalMarkdown, text: string) {
  const r = inc.render(text);
  return { html: r.segments.map((s) => s.html()).join(''), toc: r.toc, segments: r.segments };
}

function expectSame(inc: IncrementalMarkdown, text: string, label: string) {
  const want = full.render(text);
  const got = joined(inc, text);
  if (got.html !== want.html) {
    // Narrow the report to the first difference.
    let i = 0;
    while (got.html[i] === want.html[i]) i++;
    throw new Error(`${label}: HTML differs at ${i}\nwant: ${want.html.slice(Math.max(0, i - 80), i + 120)}\n got: ${got.html.slice(Math.max(0, i - 80), i + 120)}`);
  }
  expect(got.toc, label).toEqual(want.toc);
}

/** Markdown files from the repository and installed packages: a varied real-world corpus. */
function corpus(): [string, string][] {
  const out: [string, string][] = [];
  const walk = (dir: string, depth: number) => {
    if (out.length >= 160 || depth > 4) return;
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of names) {
      if (out.length >= 160) return;
      const path = join(dir, name);
      let st;
      try {
        st = statSync(path);
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        if (name !== '.git' && name !== 'dist' && name !== 'out') walk(path, depth + 1);
      } else if (/\.(md|markdown)$/i.test(name) && st.size < 400_000) {
        out.push([path.slice(root.length + 1), readFileSync(path, 'utf8')]);
      }
    }
  };
  walk(join(root, 'samples'), 0);
  out.push(['README.md', readFileSync(join(root, 'README.md'), 'utf8')]);
  walk(join(root, 'node_modules'), 0);
  return out;
}

const tricky = [
  '---\ntitle: x\ntags: [a, b]\n---\n# Title\n\ntext',
  '# A\n\n# A\n\n## A\n\n> # A\n\n- # A',
  'Para[^1] and [^2] and [^1] again ^[inline *note*] and ^[two https://x.y]\n\n[^1]: One\n    continued\n\n[^2]: Two with [^1] and $x$\n\n> quote [^2]\n',
  '[foo]: /url "title"\n\nUse [foo] and [bar].\n\n[bar]: /b\n\n[foo]: /ignored\n',
  '<details>\n<summary>S</summary>\n\nInside **md**\n\n- a\n- b\n\n</details>\n\nAfter',
  '<div align="center">\n\n# Centered\n\n</div>\n\n<b>open\n\npara\n\n<!-- comment\n\nstill comment\n-->\n\nend',
  'a <span>x\n\nnext </span> y\n\n<p>raw\n\ntail',
  '| a | b |\n|---|---|\n| 1 | 2 |\npara\n| x |\n|---|\n',
  '```js\nconst a = 1;\n```\n\n```mermaid\ngraph TD; A-->B\n```\n\n~~~\nunclosed fence\n\n# not a heading',
  '$$\nx^2\n$$\n\n$$\nunclosed math\n\n# h',
  '- [ ] task\n- [x] done\n\n1. one\n2. two\n\n   indented para\n\n    code\n',
  '> [!NOTE]\n> Hello\n\n> [!WARNING]\n> Careful\n> more\n',
  'Setext\n===\n\nAnother\n---\n\ntext\n***\n',
  'bell \u0007 12 \u0007 char\n\n# h\u0007\n',
  '[^a]: def first\n\nref [^a] [^a] [^missing]\n\n[^b]: unused\n',
];

describe('incremental markdown', () => {
  it('renders the corpus exactly like the full renderer', () => {
    const docs = [...tricky.map((t, i) => [`tricky-${i}`, t] as [string, string]), ...corpus()];
    expect(docs.length).toBeGreaterThan(20);
    for (const [name, text] of docs) {
      expectSame(new IncrementalMarkdown(), text, name);
    }
  }, 60_000);

  it('stays exact across random edits', () => {
    const docs = [...tricky, ...corpus().slice(0, 25).map((d) => d[1])];
    const snippets = ['\n', '\n\n', '# ', '- ', '> ', '```\n', '$$\n', '[^1]', '^[n]', '[foo]', '| a |\n|---|\n', '<div>\n', '</div>\n', 'x', '**', '\n---\n', '[^1]: d\n', '[foo]: /u\n'];
    let seed = 7;
    const rnd = (n: number) => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed % n;
    };
    for (const doc of docs) {
      const inc = new IncrementalMarkdown();
      let text = doc;
      expectSame(inc, text, 'start');
      for (let step = 0; step < 60; step++) {
        const at = rnd(text.length + 1);
        const kind = rnd(3);
        if (kind === 0) {
          text = text.slice(0, at) + snippets[rnd(snippets.length)] + text.slice(at);
        } else if (kind === 1) {
          text = text.slice(0, at) + text.slice(at + rnd(40));
        } else {
          // move a line: big structural changes
          const lines = text.split('\n');
          const [line] = lines.splice(rnd(lines.length), 1);
          lines.splice(rnd(lines.length + 1), 0, line);
          text = lines.join('\n');
        }
        expectSame(inc, text, `edit ${step}: ${JSON.stringify(text.slice(Math.max(0, at - 30), at + 30))}`);
      }
    }
  }, 60_000);

  it('reuses blocks: one edited paragraph is one small patch', () => {
    const sections = Array.from({ length: 300 }, (_, i) => `## S${i}\n\nText ${i} with *em* and [^${i}].\n\n[^${i}]: Note ${i}.\n`);
    const text = sections.join('\n');
    const session = new MarkdownPreviewSession();
    const first = [...session.update(text, false, Infinity)].flat();
    expect(first.at(-1)?.final).toBe(true);
    const edited = text.replace('Text 150 with', 'Text 150X with');
    const [patch] = [...session.update(edited, false, Infinity)].flat();
    expect(patch.ops).toHaveLength(1);
    expect(patch.ops[0].remove).toBe(1);
    expect(patch.ops[0].insert).toHaveLength(1);
    expect(patch.ops[0].insert[0].html).toContain('150X');
    expect(patch.sourceEdit).toEqual({ from: text.indexOf('Text 150') + 8, to: text.indexOf('Text 150') + 8, text: 'X' });
    // A new line shifts what follows instead of re-sending it.
    const inserted = edited.replace('## S10\n', '## S10\n\nNew paragraph\n');
    const [shift] = [...session.update(inserted, false, Infinity)].flat();
    // The new block, then the footnote list (its line numbers moved).
    expect(shift.ops.map((o) => o.insert.length)).toEqual([1, 1]);
    expect(shift.ops[0].shift).toBe(2);
  });

  it('streams a long first render in slices', () => {
    const text = Array.from({ length: 3000 }, (_, i) => `Paragraph ${i} with \`code\` and **bold** text.\n`).join('\n');
    const session = new MarkdownPreviewSession();
    const messages = [...session.update(text, false, 0)].flat();
    expect(messages.length).toBeGreaterThan(2);
    expect(messages[0].reset).toBe(true);
    expect(messages[0].source).toBe(text);
    expect(messages.slice(1).every((m) => !m.reset && m.ops.every((o) => o.remove === 0))).toBe(true);
    const html = messages.flatMap((m) => m.ops.flatMap((o) => o.insert.map((s) => s.html))).join('');
    expect(html).toBe(full.render(text).html);
  });

  it('diffs segments by key and shift', () => {
    const seg = (key: string, start: number) => ({ key, start, fixed: false, html: () => key });
    const old = [seg('a', 0), seg('b', 2), seg('c', 4)].map(({ key, start, fixed }) => ({ key, start, fixed }));
    expect(diffSegments(old, [seg('a', 0), seg('x', 2), seg('c', 5)], 1)).toMatchObject([{ start: 1, remove: 1, shift: 1 }]);
    expect(diffSegments(old, [seg('a', 0), seg('b', 2), seg('c', 4)], 0)).toMatchObject([{ start: 3, remove: 0 }]);
  });

  it('computes minimal text edits', () => {
    expect(textEdit('hello world', 'hello brave world')).toEqual({ from: 6, to: 6, text: 'brave ' });
    expect(textEdit('abc', 'abc')).toEqual({ from: 3, to: 3, text: '' });
  });
});
