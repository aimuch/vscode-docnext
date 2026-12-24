// Incremental Markdown rendering. Pure (no vscode imports): the provider, the dev harness and
// the unit tests share it.
//
// The document is split into top-level blocks with markdown-it's own block rules. After an edit
// only the blocks around the change are parsed again (parsing resumes at a block boundary and
// stops as soon as it meets an unchanged boundary of the previous parse). Each block is rendered
// on its own and cached by its source text, with line numbers stored relative to the block, so
// a block that only moved is reused as is. What depends on the rest of the document (heading
// ids, footnote numbers, link reference definitions) is part of the cache check. The output is
// a list of segments, HTML that can be parsed on its own, which the webview patches in place.
//
// The result is the same HTML as MarkdownRenderer.render (checked by the unit tests over a
// corpus and random edits). Documents the block model cannot express exactly fall back to the
// full renderer, as one segment.
import type { MarkdownIt, StateBlock, StateCore, Token } from 'markdown-it';
import type { TocEntry } from '../../common/protocol';
import { commonPrefix, commonSuffix } from '../../common/textDiff';
import {
  annotate,
  closeFootnote,
  createMarkdownIt,
  footnoteOpen,
  footnoteParagraph,
  type FootnoteItem,
  MarkdownRenderer,
  normalizeSource,
  renderFrontMatterHtml,
  slugify,
  splitFrontMatter,
} from './renderer';

/** Core rules that run on the tokens of one block, in markdown-it's order. */
const INLINE_RULES = ['inline', 'linkify', 'replacements', 'smartquotes', 'text_join'];
/** Every core rule the block model knows; any other one disables incremental rendering. */
const KNOWN_RULES = new Set(['normalize', 'block', 'strip_references', 'footnote_tail', 'docnext_annotate', ...INLINE_RULES]);

/** Wraps relative line numbers in rendered HTML so they can be offset without parsing. */
const MARK = '\u0007';
const MARK_SPLIT = /\u0007(\d+)\u0007/;
const MARK_ALL = /\u0007(\d+)\u0007/g;
const markLine = (line: number) => `${MARK}${line}${MARK}`;

interface RootBlock {
  /** First source line (absolute) and the line after the block. */
  start: number;
  end: number;
  /** Block-level tokens as parsed, maps relative to `start`. Never mutated. */
  tokens: Token[];
  /** Source text of the block's lines: the cache key. */
  text: string;
  /** Whether link reference / footnote definitions can matter to it. */
  bracket: boolean;
  /** Holds link reference definitions (also nested, e.g. in a blockquote). */
  refs: boolean;
}

type FnEvent = { label: string } | { item: FootnoteItem };

interface Entry {
  id: number;
  /** Link reference / footnote definitions the block was rendered with ('' if it has no '['). */
  sig: string;
  /** Absolute start line for blocks rendered with absolute lines; -1 for relative ones. */
  abs: number;
  /** Headings, `line` relative unless `abs` >= 0. */
  headings: TocEntry[];
  /** Footnote references in order, with the numbers they got. */
  events: FnEvent[];
  fnSig: string;
  /** Rendered only for this exact position in the document (unusual footnote nesting). */
  volatile: boolean;
  /** Requires the full renderer. */
  unsupported: boolean;
  /** Rendered HTML split around line numbers: text, line, text, line, … */
  parts: string[];
  /** Raw HTML open/close tags, for grouping blocks whose HTML only parses together. */
  ops: string[];
  /** Footnote definitions: label and processed content tokens. */
  label?: string;
  defTokens?: Token[];
}

interface Piece {
  key: string;
  start: number;
  fixed: boolean;
  ops: string[];
  html: () => string;
}

/** HTML that parses on its own; `start` is its first source line, -1 for fixed segments. */
export interface Segment {
  key: string;
  start: number;
  /** Lines inside do not move with the document (front matter, footnotes, fallback). */
  fixed: boolean;
  html: () => string;
}

export interface IncrementalResult {
  segments: Segment[];
  toc: TocEntry[];
  /** Body line count; segments after an edit move by the difference. */
  lines: number;
}

// ------------------------------------------------------------------- raw HTML balance

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'keygen', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
/** Elements the HTML parser re-opens in later content when they are closed implicitly. */
const FORMATTING = new Set(['a', 'b', 'big', 'code', 'em', 'font', 'i', 'nobr', 's', 'small', 'strike', 'strong', 'tt', 'u']);
const RAW_TEXT = new Set(['script', 'style', 'textarea', 'title', 'xmp', 'iframe', 'noembed', 'noframes', 'noscript']);
/** A tag that never closes: everything after it parses as one piece. */
const POISON = '!';

const isSpace = (c: string) => c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f';

/**
 * Open / close tags of raw HTML, tokenized the way the HTML parser reads tags (names run to
 * whitespace, "/" or ">"; quotes only matter in attribute values). Anything it cannot follow
 * (unterminated tags or comments, raw-text elements left open) is a POISON.
 */
function htmlOps(html: string, ops: string[]): void {
  let i = html.indexOf('<');
  while (i >= 0 && i < html.length) {
    if (html.startsWith('<!--', i)) {
      const end = html.indexOf('-->', i + 4);
      if (end < 0) {
        ops.push(POISON);
        return;
      }
      i = html.indexOf('<', end + 3);
      continue;
    }
    const close = html[i + 1] === '/';
    const nameStart = close ? i + 2 : i + 1;
    if (!/[a-zA-Z]/.test(html[nameStart] ?? '')) {
      // Not a tag ("<" text, "<!DOCTYPE", "<?…"): the parser reads it as text or a bogus comment.
      const end = html[i + 1] === '!' || html[i + 1] === '?' ? html.indexOf('>', i) : i;
      if (end < 0) {
        ops.push(POISON);
        return;
      }
      i = html.indexOf('<', end + 1);
      continue;
    }
    let j = nameStart;
    while (j < html.length && !isSpace(html[j]) && html[j] !== '/' && html[j] !== '>') {
      j++;
    }
    const name = html.slice(nameStart, j).toLowerCase();
    // Attributes: skip to ">", honouring quoted values.
    let end = -1;
    while (j < html.length) {
      const c = html[j];
      if (c === '>') {
        end = j;
        break;
      }
      if (c === '=') {
        j++;
        while (j < html.length && isSpace(html[j])) j++;
        const q = html[j];
        if (q === '"' || q === "'") {
          const closeQuote = html.indexOf(q, j + 1);
          if (closeQuote < 0) {
            break;
          }
          j = closeQuote + 1;
          continue;
        }
        continue;
      }
      j++;
    }
    if (end < 0) {
      ops.push(POISON);
      return;
    }
    if (close) {
      ops.push(`-${name}`);
    } else if (!VOID.has(name)) {
      ops.push(`+${name}`);
      if (RAW_TEXT.has(name)) {
        // Its content is text up to the matching end tag.
        const closeAt = html.toLowerCase().indexOf(`</${name}`, end + 1);
        if (closeAt < 0) {
          ops.push(POISON);
          return;
        }
        i = closeAt;
        continue;
      }
    }
    i = html.indexOf('<', end + 1);
  }
}

function tokenOps(tokens: Token[], ops: string[] = []): string[] {
  for (const tok of tokens) {
    if (tok.type === 'html_block' || tok.type === 'html_inline') {
      htmlOps(tok.content, ops);
    }
    if (tok.children) {
      tokenOps(tok.children, ops);
    }
  }
  return ops;
}

function applyOps(stack: string[], ops: string[]): void {
  for (const op of ops) {
    if (op === POISON) {
      stack.push(POISON);
      continue;
    }
    const name = op.slice(1);
    if (op[0] === '+') {
      stack.push(name);
      continue;
    }
    const at = stack.lastIndexOf(name);
    if (at < 0) {
      continue; // stray end tag: ignored the same way wherever it is parsed
    }
    const closed = stack.splice(at);
    // Implicitly closed formatting elements would be reconstructed in the following content.
    if (closed.slice(1).some((n) => FORMATTING.has(n) || n === POISON)) {
      stack.push(POISON);
    }
  }
}

// ------------------------------------------------------------------- tokens

function cloneToken(TokenClass: typeof Token, t: Token, offset: number): Token {
  const c = new TokenClass(t.type, t.tag, t.nesting);
  c.attrs = t.attrs ? t.attrs.map((a) => [a[0], a[1]]) : null;
  c.map = t.map ? [t.map[0] + offset, t.map[1] + offset] : null;
  c.level = t.level;
  c.children = t.children ? t.children.map((k) => cloneToken(TokenClass, k, offset)) : null;
  c.content = t.content;
  c.markup = t.markup;
  c.info = t.info;
  c.meta = t.meta ? Object.assign(Object.create(Object.getPrototypeOf(t.meta) as object | null) as object, t.meta) : t.meta;
  c.block = t.block;
  c.hidden = t.hidden;
  return c;
}

function containsType(tokens: Token[] | null, type: string): boolean {
  return !!tokens?.some((t) => t.type === type || containsType(t.children, type));
}

interface Footnotes {
  refs?: Record<string, number>;
  list?: FootnoteItem[];
}

interface MdEnv {
  references?: Record<string, unknown>;
  footnotes?: Footnotes;
}

// ------------------------------------------------------------------- renderer

let nextEntryId = 1;

export class IncrementalMarkdown {
  private readonly md: MarkdownIt = createMarkdownIt();
  private readonly full = new MarkdownRenderer();
  private readonly inlineRules: ((state: StateCore) => unknown)[] = [];
  private readonly supported: boolean;
  private readonly TokenClass: typeof Token;

  private prevBody: string | undefined;
  private prevBlocks: RootBlock[] = [];
  /** Rendered blocks by source text; entries unused for one render are dropped. */
  private cache = new Map<string, Entry[]>();
  private older = new Map<string, Entry[]>();
  private refInfo = new Map<string, Record<string, unknown>>();
  private tailItems = new Map<string, string>();
  private readonly tokenIds = new WeakMap<object, number>();

  constructor() {
    const rules = (this.md.core.ruler as unknown as { __rules__: { name: string; enabled: boolean; fn: (s: StateCore) => unknown }[] }).__rules__;
    this.TokenClass = new this.md.core.State('', this.md, {}).Token;
    this.supported = rules.every((r) => !r.enabled || KNOWN_RULES.has(r.name));
    for (const name of INLINE_RULES) {
      const rule = rules.find((r) => r.name === name && r.enabled);
      if (rule) {
        this.inlineRules.push(rule.fn);
      }
    }
  }

  /** Renders the whole text; same HTML as MarkdownRenderer.render joined over the segments. */
  render(text: string): IncrementalResult {
    const steps = this.steps(text, Infinity);
    for (;;) {
      const next = steps.next();
      if (next.done) {
        return next.value;
      }
    }
  }

  /**
   * Renders in slices of about `sliceMs`; each yield carries the segments that are complete so
   * far, so a long document can be shown while the rest is rendered.
   */
  *steps(text: string, sliceMs: number): Generator<{ segments: Segment[]; lines: number }, IncrementalResult, void> {
    const { frontMatter, frontMatterEndLine, body: rawBody } = splitFrontMatter(text);
    const body = normalizeSource(rawBody);
    if (!this.supported) {
      return this.fallback(text, body);
    }
    const blocks = this.parseBlocks(body);
    const lines = blocks.lineMax;

    // Document-wide context, rebuilt like markdown-it's block pass leaves it.
    const env: MdEnv = {};
    const defLabels: string[] = [];
    for (const b of blocks.list) {
      const first = b.tokens[0];
      if (b.refs) {
        for (const [label, value] of Object.entries(this.referencesOf(b.text))) {
          env.references ??= {};
          if (env.references[label] === undefined) {
            env.references[label] = value;
          }
        }
      }
      if (first?.type === 'footnote_reference_open') {
        const label = (first.meta as { label: string }).label;
        env.footnotes ??= {};
        env.footnotes.refs ??= {};
        env.footnotes.refs[`:${label}`] = -1;
        defLabels.push(label);
      }
    }
    const docSig = `${JSON.stringify(env.references ?? null)}\u0001${defLabels.join('\u0001')}`;

    const used = new Map<string, number>();
    const toc: TocEntry[] = [];
    const pieces: Piece[] = [];
    const defs = new Map<string, { entry: Entry; start: number }>();
    if (frontMatter !== undefined) {
      const html = `${renderFrontMatterHtml(frontMatter, frontMatterEndLine ?? 1)}\n`;
      pieces.push({ key: `fm:${html}`, start: 0, fixed: true, ops: [], html: () => html });
    }

    const nextCache = new Map<string, Entry[]>();
    let sliceEnd = performance.now() + sliceMs;
    let emitted = 0;
    for (const b of blocks.list) {
      const first = b.tokens[0];
      if (!first || first.type === 'reference_definition') {
        continue;
      }
      const isDef = first.type === 'footnote_reference_open';
      const sig = b.bracket ? docSig : '';
      const entry = this.lookup(b, sig, env, used) ?? this.renderBlock(b, isDef, sig, env, used);
      if (entry.unsupported) {
        return this.fallback(text, body);
      }
      const variants = nextCache.get(b.text);
      if (!variants) {
        nextCache.set(b.text, [entry]);
      } else if (!variants.includes(entry)) {
        variants.push(entry);
      }
      const offset = entry.abs >= 0 ? 0 : b.start;
      for (const h of entry.headings) {
        toc.push({ ...h, line: h.line + offset });
      }
      if (isDef) {
        defs.set(entry.label!, { entry, start: b.start });
        continue;
      }
      const start = b.start;
      pieces.push({
        key: `b${entry.id}`,
        start,
        fixed: entry.abs >= 0,
        ops: entry.ops,
        html: () => joinParts(entry.parts, entry.abs >= 0 ? 0 : start),
      });
      if (performance.now() > sliceEnd) {
        const done = completeSegments(pieces);
        if (done.length > emitted) {
          emitted = done.length;
          yield { segments: done, lines };
        }
        sliceEnd = performance.now() + sliceMs;
      }
    }
    // Blocks of the previous render that were not reused stay one more render (undo).
    this.older = this.cache;
    for (const text of nextCache.keys()) {
      this.older.delete(text);
    }
    this.cache = nextCache;

    const tail = this.footnoteTail(env, defs);
    if (tail) {
      pieces.push(tail);
    }
    return { segments: mergePieces(pieces), toc, lines };
  }

  // ----------------------------------------------------------------- block parse

  private parseBlocks(body: string): { list: RootBlock[]; lineMax: number } {
    const md = this.md;
    const state: StateBlock = new md.block.State(body, md, {}, []);
    const lineMax = state.lineMax;
    const prev = this.prevBody;
    const prevBlocks = this.prevBlocks;
    if (prev === body) {
      return { list: prevBlocks, lineMax };
    }

    let keep = 0;
    let line = 0;
    let suffixLine = Infinity;
    let delta = 0;
    const oldStarts = new Map<number, number>();
    if (prev !== undefined && prevBlocks.length) {
      const p = commonPrefix(prev, body);
      const s = commonSuffix(prev, body, Math.min(prev.length, body.length) - p);
      const changed = lineAt(state, p, lineMax);
      // A block's extent can depend on the line after its end and the one after that (a table
      // delimiter row), so parsing resumes at a block starting at least two lines earlier.
      while (keep < prevBlocks.length && prevBlocks[keep].start <= changed - 2) {
        keep++;
      }
      keep = Math.max(0, keep - 1);
      line = keep < prevBlocks.length ? prevBlocks[keep].start : 0;
      if (keep === 0) {
        line = 0;
      }
      // Lines that are whole and unchanged in both texts start after the first line break of the
      // common suffix (the character before the suffix differs, so its line may not be whole).
      const nl = body.indexOf('\n', body.length - s);
      suffixLine = nl < 0 ? lineMax : lineAt(state, nl, lineMax) + 1;
      delta = lineMax - (this.prevLineMax ?? lineMax);
      for (let i = keep; i < prevBlocks.length; i++) {
        oldStarts.set(prevBlocks[i].start, i);
      }
    }

    const list = prevBlocks.slice(0, keep);
    const rules = md.block.ruler.getRules('');
    while (line < lineMax) {
      line = state.skipEmptyLines(line);
      if (line >= lineMax) {
        break;
      }
      if (line >= suffixLine) {
        const old = oldStarts.get(line - delta);
        if (old !== undefined) {
          for (let i = old; i < prevBlocks.length; i++) {
            const b = prevBlocks[i];
            list.push(delta ? { ...b, start: b.start + delta, end: b.end + delta } : b);
          }
          break;
        }
      }
      state.line = line;
      const before = state.tokens.length;
      let ok = false;
      for (const rule of rules) {
        if (rule(state, line, lineMax, false)) {
          ok = true;
          break;
        }
      }
      if (!ok || state.line <= line) {
        throw new Error('markdown block rules made no progress');
      }
      const tokens = state.tokens.splice(before);
      for (const t of tokens) {
        relativize(t, line);
      }
      const end = state.line;
      const text = body.slice(state.bMarks[line], end < lineMax ? state.bMarks[end] : body.length);
      list.push({ start: line, end, tokens, text, bracket: text.includes('['), refs: tokens.some((t) => t.type === 'reference_definition') });
      line = end;
    }
    this.prevBody = body;
    this.prevBlocks = list;
    this.prevLineMax = lineMax;
    return { list, lineMax };
  }

  private prevLineMax: number | undefined;

  private referencesOf(text: string): Record<string, unknown> {
    let refs = this.refInfo.get(text);
    if (!refs) {
      const env: MdEnv = {};
      this.md.block.parse(text, this.md, env as never, []);
      refs = env.references ?? {};
      if (this.refInfo.size > 5000) {
        this.refInfo.clear();
      }
      this.refInfo.set(text, refs);
    }
    return refs;
  }

  // ----------------------------------------------------------------- blocks

  /** A cached rendering that is valid at this position, with its effects applied; else none. */
  private lookup(b: RootBlock, sig: string, env: MdEnv, used: Map<string, number>): Entry | undefined {
    const variants = this.cache.get(b.text) ?? this.older.get(b.text);
    if (!variants) {
      return undefined;
    }
    for (const e of variants) {
      if (e.sig !== sig || e.volatile || (e.abs >= 0 && e.abs !== b.start)) {
        continue;
      }
      const undoSlugs = applyHeadings(e, used);
      if (undoSlugs === undefined) {
        continue;
      }
      const undoNotes = applyFootnotes(e, env);
      if (undoNotes === undefined) {
        undoSlugs();
        continue;
      }
      return e;
    }
    return undefined;
  }

  private renderBlock(b: RootBlock, isDef: boolean, sig: string, env: MdEnv, used: Map<string, number>): Entry {
    const md = this.md;
    const TokenClass = this.TokenClass;
    // A literal marker character in the text would be mistaken for a line number.
    const absolute = b.text.includes(MARK);
    const offset = absolute ? b.start : 0;
    // Definitions render nothing (markdown-it's strip_references core rule).
    const tokens = b.tokens.filter((t) => t.type !== 'reference_definition').map((t) => cloneToken(TokenClass, t, offset));
    const listBefore = env.footnotes?.list?.length ?? 0;
    const state = new md.core.State('', md, env as never);
    state.tokens = tokens;
    for (const rule of this.inlineRules) {
      rule(state);
    }
    const entry: Entry = {
      id: nextEntryId++,
      sig,
      abs: absolute ? b.start : -1,
      headings: [],
      events: [],
      fnSig: '',
      volatile: false,
      unsupported: false,
      parts: [],
      ops: [],
    };
    const slug = (base: string) => {
      const seen = used.get(base) ?? 0;
      used.set(base, seen + 1);
      return seen ? `${base}-${seen}` : base;
    };
    const lineText = absolute ? String : markLine;
    const body = isDef ? state.tokens.slice(1, -1) : state.tokens;
    // Nested footnote definitions move to the end of the document; headings in footnotes get
    // their ids after all others. Neither fits a block on its own.
    if (containsType(body, 'footnote_reference_open') || (isDef && containsType(body, 'heading_open'))) {
      entry.unsupported = true;
      return entry;
    }

    // Footnote references in the order markdown-it numbered them.
    const fn = env.footnotes;
    const sigParts: string[] = [];
    const visit = (list: Token[] | null, nested: boolean) => {
      for (const t of list ?? []) {
        if (t.type === 'footnote_ref') {
          const meta = t.meta as { id: number; subId?: number; label?: string };
          if (nested) {
            entry.volatile = true;
          }
          if (meta.label !== undefined) {
            entry.events.push({ label: meta.label });
            sigParts.push(`${meta.id}.${meta.subId}`);
          } else {
            const item = fn!.list![meta.id];
            entry.events.push({ item });
            sigParts.push(`${meta.id}i`);
            if (containsType(item.tokens ?? null, 'footnote_ref')) {
              entry.volatile = true;
            }
          }
        }
        if (t.children) {
          visit(t.children, nested || t.type !== 'inline');
        }
      }
    };
    visit(state.tokens, false);
    entry.fnSig = sigParts.join(',');
    // Inline footnotes are finished (linkify…) like markdown-it does once they reach the tail.
    for (let id = listBefore; id < (fn?.list?.length ?? 0); id++) {
      const item = fn!.list![id];
      if (item.tokens) {
        const tail = new md.core.State('', md, env as never);
        tail.tokens = footnoteParagraph(TokenClass, item);
        for (const rule of this.inlineRules.slice(1)) {
          rule(tail);
        }
        item.tokens = tail.tokens[1].children!;
      }
    }

    const toc: TocEntry[] = [];
    annotate(body, TokenClass, toc, slug, lineText);
    entry.headings = toc;
    if (isDef) {
      entry.label = (state.tokens[0].meta as { label: string }).label;
      entry.defTokens = body;
      entry.ops = tokenOps(body);
      return entry;
    }
    const html = md.renderer.render(body, md.options, env as never);
    entry.parts = absolute ? [html] : html.split(MARK_SPLIT);
    entry.ops = tokenOps(body);
    return entry;
  }

  // ----------------------------------------------------------------- footnotes

  private footnoteTail(env: MdEnv, defs: Map<string, { entry: Entry; start: number }>): Piece | undefined {
    const list = env.footnotes?.list;
    if (!list) {
      return undefined;
    }
    const md = this.md;
    const TokenClass = this.TokenClass;
    const next = new Map<string, string>();
    const ops: string[] = [];
    let html = md.renderer.render([new TokenClass('footnote_block_open', '', 1)], md.options, env as never);
    // As in markdown-it-footnote, a footnote without content repeats the previous one's.
    let carried: { tokens: Token[]; key: string; start: number; abs: boolean } | undefined;
    for (let i = 0; i < list.length; i++) {
      const item = list[i];
      if (item.tokens) {
        let id = this.tokenIds.get(item.tokens);
        if (id === undefined) {
          id = nextEntryId++;
          this.tokenIds.set(item.tokens, id);
        }
        carried = { tokens: footnoteParagraph(TokenClass, item), key: `i${id}`, start: 0, abs: true };
      } else if (item.label) {
        const def = defs.get(item.label);
        carried = def ? { tokens: def.entry.defTokens!, key: `d${def.entry.id}@${def.start}`, start: def.start, abs: def.entry.abs >= 0 } : undefined;
      }
      const key = `${i}|${item.count}|${item.label ?? ''}|${carried?.key ?? ''}`;
      let itemHtml = this.tailItems.get(key);
      if (itemHtml === undefined) {
        const out = [footnoteOpen(TokenClass, i, item.label), ...(carried?.tokens ?? [])];
        closeFootnote(TokenClass, out, i, item);
        itemHtml = md.renderer.render(out, md.options, env as never);
        if (carried && !carried.abs) {
          const start = carried.start;
          itemHtml = itemHtml.replace(MARK_ALL, (_, n: string) => String(Number(n) + start));
        }
      }
      next.set(key, itemHtml);
      html += itemHtml;
      if (carried) {
        tokenOps(carried.tokens, ops);
      }
    }
    html += md.renderer.render([new TokenClass('footnote_block_close', '', -1)], md.options, env as never);
    this.tailItems = next;
    return { key: `tail:${html}`, start: -1, fixed: true, ops, html: () => html };
  }

  // ----------------------------------------------------------------- fallback

  private fallback(text: string, body: string): IncrementalResult {
    const { html, toc } = this.full.render(text);
    this.prevBody = undefined;
    this.prevBlocks = [];
    const lines = body.split('\n').length;
    return { segments: [{ key: `full:${html}`, start: -1, fixed: true, html: () => html }], toc, lines };
  }
}

function relativize(t: Token, offset: number): void {
  if (t.map) {
    t.map = [t.map[0] - offset, t.map[1] - offset];
  }
  for (const c of t.children ?? []) {
    relativize(c, offset);
  }
}

/** The line holding character `pos`. */
function lineAt(state: StateBlock, pos: number, lineMax: number): number {
  let lo = 0;
  let hi = lineMax - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (state.bMarks[mid] <= pos) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return Math.max(0, lo);
}

function joinParts(parts: string[], offset: number): string {
  if (parts.length === 1) {
    return parts[0];
  }
  let out = '';
  for (let i = 0; i < parts.length; i++) {
    out += i % 2 ? String(Number(parts[i]) + offset) : parts[i];
  }
  return out;
}

/** Assigns the entry's heading ids if they come out as cached; returns an undo, or undefined. */
function applyHeadings(e: Entry, used: Map<string, number>): (() => void) | undefined {
  if (!e.headings.length) {
    return () => undefined;
  }
  const saved: [string, number | undefined][] = [];
  const undo = () => {
    for (let i = saved.length - 1; i >= 0; i--) {
      const [base, value] = saved[i];
      if (value === undefined) {
        used.delete(base);
      } else {
        used.set(base, value);
      }
    }
  };
  for (const h of e.headings) {
    const base = slugify(h.text) || 'section';
    const seen = used.get(base);
    saved.push([base, seen]);
    used.set(base, (seen ?? 0) + 1);
    if ((seen ? `${base}-${seen}` : base) !== h.id) {
      undo();
      return undefined;
    }
  }
  return undo;
}

/** Replays the entry's footnote references if they get the cached numbers; else undefined. */
function applyFootnotes(e: Entry, env: MdEnv): (() => void) | undefined {
  if (!e.events.length) {
    return () => undefined;
  }
  const hadFootnotes = env.footnotes !== undefined;
  const hadList = env.footnotes?.list !== undefined;
  const listLength = env.footnotes?.list?.length ?? 0;
  const refsSaved: [string, number][] = [];
  const countsSaved: [FootnoteItem, number][] = [];
  const undo = () => {
    if (!hadFootnotes) {
      delete env.footnotes;
      return;
    }
    // Newest first: one footnote can be saved several times.
    for (let i = countsSaved.length - 1; i >= 0; i--) {
      countsSaved[i][0].count = countsSaved[i][1];
    }
    for (let i = refsSaved.length - 1; i >= 0; i--) {
      env.footnotes!.refs![refsSaved[i][0]] = refsSaved[i][1];
    }
    if (!hadList) {
      delete env.footnotes!.list;
    } else {
      env.footnotes!.list!.length = listLength;
    }
  };
  const sig: string[] = [];
  for (const ev of e.events) {
    env.footnotes ??= {};
    const fn = env.footnotes;
    if ('label' in ev) {
      const key = `:${ev.label}`;
      const known = fn.refs?.[key];
      if (known === undefined) {
        undo();
        return undefined;
      }
      fn.list ??= [];
      let id = known;
      if (id < 0) {
        id = fn.list.length;
        fn.list[id] = { label: ev.label, count: 0 };
        refsSaved.push([key, known]);
        fn.refs![key] = id;
      } else {
        countsSaved.push([fn.list[id], fn.list[id].count]);
      }
      sig.push(`${id}.${fn.list[id].count}`);
      fn.list[id].count++;
    } else {
      fn.list ??= [];
      const id = fn.list.length;
      fn.list[id] = ev.item;
      sig.push(`${id}i`);
    }
  }
  if (sig.join(',') !== e.fnSig) {
    undo();
    return undefined;
  }
  return undo;
}

/** Groups pieces so raw HTML opened in one is closed in the same segment. */
function groupPieces(pieces: Piece[]): { groups: Piece[][]; open: Piece[] } {
  const groups: Piece[][] = [];
  const stack: string[] = [];
  let current: Piece[] = [];
  for (const p of pieces) {
    current.push(p);
    applyOps(stack, p.ops);
    if (!stack.length) {
      groups.push(current);
      current = [];
    }
  }
  return { groups, open: current };
}

function toSegment(group: Piece[]): Segment {
  if (group.length === 1) {
    const p = group[0];
    return { key: p.key, start: p.fixed ? -1 : p.start, fixed: p.fixed, html: p.html };
  }
  const fixed = group.some((p) => p.fixed);
  // A fixed group cannot move: its key pins the line of every block in it.
  const key = group.map((p) => (fixed ? `${p.key}@${p.start}` : p.key)).join(',');
  return { key, start: fixed ? -1 : group[0].start, fixed, html: () => group.map((p) => p.html()).join('') };
}

export function mergePieces(pieces: Piece[]): Segment[] {
  const { groups, open } = groupPieces(pieces);
  if (open.length) {
    groups.push(open);
  }
  return groups.map(toSegment);
}

/** Segments that later blocks cannot change. */
function completeSegments(pieces: Piece[]): Segment[] {
  return groupPieces(pieces).groups.map(toSegment);
}

// ------------------------------------------------------------------- patches

export interface SegmentPatch {
  start: number;
  remove: number;
  insert: Segment[];
  shift: number;
}

export interface SentSegment {
  key: string;
  start: number;
  fixed: boolean;
}

/** Smallest replacement turning `old` into `next`; unchanged segments after it move by `delta`. */
function diffRange(old: SentSegment[], next: Segment[], delta: number): SegmentPatch {
  let p = 0;
  const max = Math.min(old.length, next.length);
  while (p < max && old[p].key === next[p].key && old[p].start === next[p].start) {
    p++;
  }
  let s = 0;
  while (s < max - p) {
    const a = old[old.length - 1 - s];
    const b = next[next.length - 1 - s];
    if (a.key !== b.key || a.fixed !== b.fixed || (!a.fixed && b.start - a.start !== delta)) {
      break;
    }
    s++;
  }
  return { start: p, remove: old.length - p - s, insert: next.slice(p, next.length - s), shift: delta };
}

const isTail = (s: { key: string } | undefined) => !!s?.key.startsWith('tail:');

/**
 * Replacements, applied in order, that turn `old` into `next`. The footnote list at the
 * end is compared on its own: its line numbers change with any edit above a definition, which
 * must not make every segment in between look changed.
 */
export function diffSegments(old: SentSegment[], next: Segment[], delta: number): SegmentPatch[] {
  if (isTail(old.at(-1)) && isTail(next.at(-1))) {
    const ops = [diffRange(old.slice(0, -1), next.slice(0, -1), delta)];
    if (old.at(-1)!.key !== next.at(-1)!.key) {
      ops.push({ start: next.length - 1, remove: 1, insert: [next.at(-1)!], shift: 0 });
    }
    return ops;
  }
  return [diffRange(old, next, delta)];
}
