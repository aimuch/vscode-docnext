// One Markdown preview's render state: what the webview shows, and the patches that bring it to
// the current text. Pure (no vscode imports): the provider and the dev harness share it.
import type { HostMessage, TocEntry } from '../../common/protocol';
import { commonPrefix, commonSuffix } from '../../common/textDiff';
export { MarkdownRenderer } from './renderer';
import { diffSegments, IncrementalMarkdown, type Segment, type SentSegment } from './incremental';

type PatchMessage = Extract<HostMessage, { type: 'mdPatch' }>;

/** Character range of `a` replaced to give `b`. */
export function textEdit(a: string, b: string): { from: number; to: number; text: string } {
  const p = commonPrefix(a, b);
  const s = commonSuffix(a, b, Math.min(a.length, b.length) - p);
  return { from: p, to: a.length - s, text: b.slice(p, b.length - s) };
}

function sameToc(a: TocEntry[], b: TocEntry[]): boolean {
  return a.length === b.length && a.every((e, i) => e.line === b[i].line && e.id === b[i].id && e.level === b[i].level && e.text === b[i].text);
}

/** Segments per message: keeps each webview update short (the browser lays out every one). */
const STREAM_CHUNK = 300;

/**
 * Splits a patch whose first operation inserts many segments into several messages; the first
 * removes what it replaces, the last carries the shift and the rest of the patch.
 */
function splitLarge(message: PatchMessage): PatchMessage[] {
  const [first, ...rest] = message.ops;
  if (!first || first.insert.length <= STREAM_CHUNK) {
    return [message];
  }
  const out: PatchMessage[] = [];
  for (let i = 0; i < first.insert.length; i += STREAM_CHUNK) {
    const insert = first.insert.slice(i, i + STREAM_CHUNK);
    const isLast = i + STREAM_CHUNK >= first.insert.length;
    const op = { start: first.start + i, remove: i === 0 ? first.remove : 0, insert, shift: isLast ? first.shift : 0 };
    out.push(
      i === 0
        ? { ...message, ops: isLast ? [op, ...rest] : [op], final: isLast && message.final, toc: isLast ? message.toc : undefined }
        : isLast
          ? { type: 'mdPatch', ops: [op, ...rest], final: message.final, toc: message.toc, escapedDecoded: message.escapedDecoded }
          : { type: 'mdPatch', ops: [op], final: false },
    );
  }
  return out;
}

export class MarkdownPreviewSession {
  private readonly renderer = new IncrementalMarkdown();
  private sent: SentSegment[] = [];
  private sentLines = 0;
  private source: string | undefined;
  private toc: TocEntry[] = [];

  /** The webview starts over (loaded or reloaded). */
  reset(): void {
    this.sent = [];
    this.sentLines = 0;
    this.source = undefined;
    this.toc = [];
  }

  /**
   * Renders `source` in slices of about `sliceMs`. Each step yields the messages to post (none
   * while a render that will replace content is still running); stop iterating to abandon a
   * render, the state stays consistent with what was posted.
   */
  *update(source: string, escapedDecoded: boolean, sliceMs = 12): Generator<PatchMessage[], void, void> {
    const streaming = this.sent.length === 0;
    let pendingSource = true;
    const steps = this.renderer.steps(source, sliceMs);
    for (;;) {
      const step = steps.next();
      if (!step.done) {
        if (streaming) {
          yield splitLarge(this.patch(step.value.segments, step.value.lines, false, source, pendingSource, escapedDecoded));
          pendingSource = false;
        } else {
          yield [];
        }
        continue;
      }
      const result = step.value;
      const last = this.patch(result.segments, result.lines, true, source, pendingSource, escapedDecoded, result.toc);
      yield splitLarge(last);
      return;
    }
  }

  private patch(
    segments: Segment[],
    lines: number,
    final: boolean,
    source: string,
    withSource: boolean,
    escapedDecoded: boolean,
    toc?: TocEntry[],
  ): PatchMessage {
    const reset = this.sent.length === 0 || undefined;
    const delta = lines - this.sentLines;
    const ops = diffSegments(this.sent, segments, delta);
    const message: PatchMessage = {
      type: 'mdPatch',
      reset,
      ops: ops
        .filter((op) => op.remove || op.insert.length || op.shift)
        .map((op) => ({ ...op, insert: op.insert.map((s) => ({ html: s.html(), fixed: s.fixed })) })),
      final,
      escapedDecoded,
    };
    // What the webview holds after this patch.
    for (const op of ops) {
      this.sent.splice(op.start, op.remove, ...op.insert.map((s) => ({ key: s.key, start: s.start, fixed: s.fixed })));
      if (op.shift) {
        for (let i = op.start + op.insert.length; i < this.sent.length; i++) {
          if (!this.sent[i].fixed) {
            this.sent[i].start += op.shift;
          }
        }
      }
    }
    this.sentLines = lines;
    if (withSource && source !== this.source) {
      if (this.source === undefined || reset) {
        message.source = source;
      } else {
        message.sourceEdit = textEdit(this.source, source);
      }
      this.source = source;
    }
    if (toc) {
      if (reset || !sameToc(toc, this.toc)) {
        message.toc = toc;
        this.toc = toc;
      }
    }
    return message;
  }
}
