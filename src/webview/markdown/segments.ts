// The Markdown preview's document as segments (HTML that parses on its own, usually one
// top-level block). Patches from the host replace segments and move the source line numbers of
// the ones after them, so an edit costs the size of the edit, not of the document.
import morphdom from 'morphdom';
import type { MdPatchOp, MdSegment } from '../../common/protocol';

export interface SegmentHooks {
  /** Runs on a freshly parsed segment before it is shown (decorations, diagram placeholders). */
  prepare(box: HTMLElement): void;
  /** morphdom hook: true to keep `from` (a drawn diagram) instead of updating it. */
  keep(from: HTMLElement, to: HTMLElement): boolean;
  countWords(text: string): number;
}

interface Segment {
  nodes: ChildNode[];
  /** Its line numbers never move (front matter, footnotes, whole-document fallback). */
  fixed: boolean;
  words: number;
  /**
   * Lines the elements inside the top-level ones still have to move by. Top-level blocks move
   * at once; the (many) nested line numbers only when something reads them (`settle`).
   */
  pending?: number;
}

const onlyElement = (nodes: ChildNode[]): HTMLElement | undefined => {
  let found: HTMLElement | undefined;
  for (const n of nodes) {
    if (n.nodeType === Node.ELEMENT_NODE) {
      if (found) {
        return undefined;
      }
      found = n as HTMLElement;
    } else if (n.nodeType !== Node.TEXT_NODE || n.nodeValue?.trim()) {
      return undefined;
    }
  }
  return found;
};

/** Same layout of the element and its surrounding whitespace text, so morphing the element suffices. */
const sameShell = (a: ChildNode[], b: ChildNode[]): boolean =>
  a.length === b.length &&
  a.every((n, i) => n.nodeType === b[i].nodeType && (n.nodeType === Node.ELEMENT_NODE || n.nodeValue === b[i].nodeValue));

const MARKER_TEXT = 'docnext-segment';
const MARKER = `<!--${MARKER_TEXT}-->`;

const diagramsIn = (nodes: ChildNode[]): HTMLElement[] =>
  nodes.flatMap((n) =>
    n instanceof HTMLElement ? [...(n.matches('.md-diagram') ? [n] : []), ...n.querySelectorAll<HTMLElement>('.md-diagram')] : [],
  );

function moveLines(node: Element, delta: number): void {
  node.setAttribute('data-line', String(Number(node.getAttribute('data-line')) + delta));
  const end = node.getAttribute('data-line-end');
  if (end !== null) {
    node.setAttribute('data-line-end', String(Number(end) + delta));
  }
}

export class SegmentView {
  private segments: Segment[] = [];
  private readonly owner = new WeakMap<Node, Segment>();

  private own(seg: Segment): Segment {
    for (const n of seg.nodes) {
      this.owner.set(n, seg);
    }
    return seg;
  }

  /** Brings the line numbers inside the block holding `node` up to date. */
  settle(node: Element): void {
    let top: Element | null = node;
    while (top && top.parentElement !== this.article) {
      top = top.parentElement;
    }
    const seg = top ? this.owner.get(top) : undefined;
    if (seg) {
      this.settleSegment(seg);
    }
  }

  /** Brings every line number up to date (before the document is read as a whole). */
  settleAll(): void {
    this.segments.forEach((seg) => this.settleSegment(seg));
  }

  private settleSegment(seg: Segment): void {
    const delta = seg.pending;
    if (!delta) {
      return;
    }
    seg.pending = 0;
    for (const n of seg.nodes) {
      if (n.nodeType === Node.ELEMENT_NODE) {
        (n as Element).querySelectorAll('[data-line]').forEach((el) => moveLines(el, delta));
      }
    }
  }

  constructor(
    private readonly article: HTMLElement,
    private readonly hooks: SegmentHooks,
  ) {}

  reset(): void {
    this.article.replaceChildren();
    this.segments = [];
  }

  get words(): number {
    let total = 0;
    for (const seg of this.segments) {
      total += seg.words;
    }
    return total;
  }

  private morphOptions() {
    return {
      onBeforeElUpdated: (from: HTMLElement, to: HTMLElement) => !this.hooks.keep(from, to) && !from.isEqualNode(to),
    };
  }

  /** Parses a segment in a detached article (the same parsing context as the real one). */
  private build(segment: MdSegment): Segment {
    const box = document.createElement('article');
    box.className = this.article.className;
    box.innerHTML = segment.html;
    const words = this.hooks.countWords(box.textContent ?? '');
    this.hooks.prepare(box);
    return { nodes: [...box.childNodes], fixed: segment.fixed, words };
  }

  /**
   * Parses many segments at once (one parser run instead of thousands): they are joined with
   * comment markers, which stay at the top level because each segment is balanced HTML.
   */
  private buildMany(list: MdSegment[]): Segment[] {
    const box = document.createElement('article');
    box.className = this.article.className;
    box.innerHTML = list.map((seg) => seg.html).join(MARKER);
    const out: Segment[] = [];
    let nodes: ChildNode[] = [];
    for (const node of [...box.childNodes]) {
      if (node.nodeType === Node.COMMENT_NODE && node.nodeValue === MARKER_TEXT) {
        out.push({ nodes, fixed: false, words: 0 });
        nodes = [];
        node.remove();
      } else {
        nodes.push(node);
      }
    }
    out.push({ nodes, fixed: false, words: 0 });
    if (out.length !== list.length) {
      // A marker ended up inside an element: parse them one by one instead.
      return list.map((seg) => this.build(seg));
    }
    out.forEach((seg, i) => {
      seg.fixed = list[i].fixed;
      let text = '';
      for (const n of seg.nodes) {
        text += n.textContent ?? '';
      }
      seg.words = this.hooks.countWords(text);
    });
    this.hooks.prepare(box);
    return out;
  }

  /** Updates in place where possible; false if the segments must be replaced instead. */
  private morph(op: MdPatchOp, removed: Segment[], fresh: Segment[], oldOnly?: HTMLElement, newOnly?: HTMLElement): boolean {
    try {
      if (removed.length === 1 && fresh.length === 1 && this.segments.length === 1) {
        // The whole document is one segment (fallback rendering): morph it like a full render.
        const box = document.createElement('article');
        box.append(...fresh[0].nodes);
        morphdom(this.article, box, { childrenOnly: true, ...this.morphOptions() });
        this.segments = [{ nodes: [...this.article.childNodes], fixed: fresh[0].fixed, words: fresh[0].words }];
        return true;
      }
      if (oldOnly && newOnly && oldOnly.tagName === newOnly.tagName && sameShell(removed[0].nodes, fresh[0].nodes)) {
        // One block changed: morph it, so unchanged parts (images, drawn diagrams) stay.
        morphdom(oldOnly, newOnly, this.morphOptions());
        this.segments[op.start] = { nodes: removed[0].nodes, fixed: fresh[0].fixed, words: fresh[0].words };
        return true;
      }
    } catch {
      // Attribute names the HTML parser accepts but setAttribute rejects (malformed raw HTML).
      if (this.segments.length === 1 && removed.length === 1) {
        this.article.replaceChildren(...fresh[0].nodes);
        this.segments = fresh;
        return true;
      }
      const rebuilt = op.insert.length === 1 ? fresh[0] : undefined;
      if (rebuilt && oldOnly?.isConnected) {
        oldOnly.replaceWith(...rebuilt.nodes);
        removed[0].nodes.forEach((n) => n.remove());
        this.segments[op.start] = rebuilt;
        return true;
      }
    }
    return false;
  }

  apply(op: MdPatchOp): void {
    const removed = this.segments.slice(op.start, op.start + op.remove);
    const fresh = op.insert.length > 1 ? this.buildMany(op.insert) : op.insert.map((s) => this.build(s));
    const oldOnly = removed.length === 1 ? onlyElement(removed[0].nodes) : undefined;
    const newOnly = fresh.length === 1 ? onlyElement(fresh[0].nodes) : undefined;
    if (!this.morph(op, removed, fresh, oldOnly, newOnly)) {
      const anchor = this.segments[op.start + op.remove]?.nodes[0] ?? null;
      const drawn = diagramsIn(removed.flatMap((seg) => seg.nodes));
      for (const seg of removed) {
        seg.nodes.forEach((n) => n.remove());
      }
      // Diagrams already drawn stay on screen (redrawn only if their source changed).
      diagramsIn(fresh.flatMap((seg) => seg.nodes)).forEach((placeholder, i) => {
        const old = drawn[i];
        if (old && this.hooks.keep(old, placeholder)) {
          placeholder.replaceWith(old);
          for (const seg of fresh) {
            seg.nodes = seg.nodes.map((n) => (n === placeholder ? old : n));
          }
        }
      });
      const frag = document.createDocumentFragment();
      fresh.forEach((seg) => frag.append(...seg.nodes));
      this.article.insertBefore(frag, anchor && anchor.parentNode === this.article ? anchor : null);
      this.segments.splice(op.start, op.remove, ...fresh);
    }
    for (let i = op.start; i < op.start + op.insert.length; i++) {
      this.own(this.segments[i]);
    }
    if (op.shift) {
      for (let i = op.start + op.insert.length; i < this.segments.length; i++) {
        const seg = this.segments[i];
        if (seg.fixed) {
          continue;
        }
        for (const n of seg.nodes) {
          if (n.nodeType === Node.ELEMENT_NODE && (n as Element).hasAttribute('data-line')) {
            moveLines(n as Element, op.shift);
          }
        }
        seg.pending = (seg.pending ?? 0) + op.shift;
      }
    }
  }
}
