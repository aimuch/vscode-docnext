// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import type { HostMessage } from '../../src/common/protocol';
import { MarkdownRenderer } from '../../src/host/markdown/renderer';
import { MarkdownPreviewSession } from '../../src/host/markdown/session';
import { SegmentView } from '../../src/webview/markdown/segments';

const full = new MarkdownRenderer();

/** Serialization with attributes sorted: morphing may reorder them, which changes nothing. */
function canonical(root: Node): string {
  let out = '';
  for (const node of root.childNodes) {
    if (node.nodeType === Node.ELEMENT_NODE) {
      const el = node as Element;
      const attrs = [...el.attributes].map((at) => `${at.name}=${JSON.stringify(at.value)}`).sort();
      out += `<${el.tagName.toLowerCase()} ${attrs.join(' ')}>${canonical(el)}</${el.tagName.toLowerCase()}>`;
    } else if (node.nodeType === Node.TEXT_NODE) {
      out += JSON.stringify(node.nodeValue);
    } else if (node.nodeType === Node.COMMENT_NODE) {
      out += `<!--${node.nodeValue}-->`;
    }
  }
  return out;
}

function expected(text: string): string {
  const box = document.createElement('article');
  box.innerHTML = full.render(text).html;
  return canonical(box);
}

describe('markdown preview segments', () => {
  it('patched DOM equals a fresh render across random edits', () => {
    const docs = [
      '# A\n\nPara one [^1].\n\n- x\n- y\n\n| a |\n|---|\n| 1 |\n\n```js\nx\n```\n\n[^1]: Note.\n',
      '---\ntitle: t\n---\n<details>\n<summary>S</summary>\n\nIn **it**\n\n</details>\n\nAfter\n\n> [!NOTE]\n> hi\n',
      Array.from({ length: 40 }, (_, i) => `## H${i % 7}\n\nText ${i} ^[inline ${i}] and [link][r].\n`).join('\n') + '\n[r]: /x\n',
      // Over 300 blocks: large replacements arrive split over several messages.
      '```\nopen\n' + Array.from({ length: 700 }, (_, i) => `p${i}`).join('\n\n') + '\n',
      // A heading inside a footnote: rendered by the full renderer as one segment.
      'Intro [^h]\n\n[^h]: # Heading in a note\n\n## After\n\ntext\n',
    ];
    const snippets = ['\n', '\n\n', '# ', '- ', '> ', '```\n', 'x', '[^1]', '<div>\n', '</div>\n', '\n---\n', '| a |\n|---|\n'];
    let seed = 11;
    const rnd = (n: number) => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed % n;
    };
    for (const doc of docs) {
      const article = document.createElement('article');
      const view = new SegmentView(article, { prepare: () => undefined, keep: () => false, countWords: (t) => t.length });
      const session = new MarkdownPreviewSession();
      const apply = (text: string) => {
        for (const m of [...session.update(text, false, 0)].flat() as Extract<HostMessage, { type: 'mdPatch' }>[]) {
          if (m.reset) view.reset();
          m.ops.forEach((op) => view.apply(op));
        }
      };
      let text = doc;
      apply(text);
      expect(canonical(article)).toBe(expected(text));
      for (let step = 0; step < 50; step++) {
        const at = rnd(text.length + 1);
        if (rnd(2)) {
          text = text.slice(0, at) + snippets[rnd(snippets.length)] + text.slice(at);
        } else {
          text = text.slice(0, at) + text.slice(at + rnd(30));
        }
        apply(text);
        // Nested line numbers move lazily: let several edits pile up before reading them.
        if (step % 3 === 2) {
          view.settleAll();
          expect(canonical(article), `step ${step}`).toBe(expected(text));
        }
      }
    }
  });
});
