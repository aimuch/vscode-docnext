// Pure, zero-dependency detector & decoder for JSON-escaped / prompt string literals
// (e.g. `"\n### 0. ...\n- item\n{\"a\": 1}\n"`) plus a safe lightweight Markdown -> HTML
// renderer for webview floating selection popovers.

export type DecodedTextKind = 'json-string' | 'escaped-text' | 'json-prompts' | 'plain';

export interface DecodedRichText {
  /** Whether escape decoding or JSON prompt extraction transformed the source. */
  decoded: boolean;
  kind: DecodedTextKind;
  /** Unescaped Markdown / text ready to render and copy. */
  text: string;
}

const ESCAPE_SIGNAL_RE = /\\(?:n|r|t|"|'|u[0-9a-fA-F]{4}|u\{[0-9a-fA-F]{1,6}\}|x[0-9a-fA-F]{2})/;
const RAW_NEWLINE_ESCAPE_RE = /\\r?\\n|\\n/;
const KEY_VALUE_STRING_RE = /^(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[A-Za-z_][\w$-]*)\s*:\s*([\s\S]+)$/;

/** Decodes common JSON / JS / Python escape sequences inside a string body. */
function decodeEscapeBody(body: string, quote?: '"' | "'" | '`'): string {
  let out = '';
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch !== '\\' || i + 1 >= body.length) {
      out += ch;
      continue;
    }
    const next = body[i + 1];
    switch (next) {
      case 'n':
        out += '\n';
        i++;
        break;
      case 'r':
        out += '\r';
        i++;
        break;
      case 't':
        out += '\t';
        i++;
        break;
      case 'b':
        out += '\b';
        i++;
        break;
      case 'f':
        out += '\f';
        i++;
        break;
      case '"':
        out += '"';
        i++;
        break;
      case "'":
        out += "'";
        i++;
        break;
      case '`':
        out += '`';
        i++;
        break;
      case '/':
        out += '/';
        i++;
        break;
      case '\\':
        out += '\\';
        i++;
        break;
      case 'u': {
        if (body[i + 2] === '{') {
          const end = body.indexOf('}', i + 3);
          if (end > i + 3) {
            const cp = parseInt(body.slice(i + 3, end), 16);
            if (Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff) {
              out += String.fromCodePoint(cp);
              i = end;
              break;
            }
          }
        }
        const hex4 = body.slice(i + 2, i + 6);
        if (/^[0-9a-fA-F]{4}$/.test(hex4)) {
          out += String.fromCharCode(parseInt(hex4, 16));
          i += 5;
          break;
        }
        out += ch;
        break;
      }
      case 'x': {
        const hex2 = body.slice(i + 2, i + 4);
        if (/^[0-9a-fA-F]{2}$/.test(hex2)) {
          out += String.fromCharCode(parseInt(hex2, 16));
          i += 3;
          break;
        }
        out += ch;
        break;
      }
      default:
        // Only swallow line-continuation backslash inside explicitly quoted literals.
        if (quote && (next === '\n' || (next === '\r' && body[i + 2] === '\n'))) {
          i += next === '\r' ? 2 : 1;
        } else {
          out += ch;
        }
        break;
    }
  }
  return out;
}

function stripTrailingPunctuation(trimmed: string): string {
  let s = trimmed;
  if (s.endsWith(',') || s.endsWith(';')) {
    const candidate = s.slice(0, -1).trimEnd();
    if (
      (candidate.startsWith('"') && candidate.endsWith('"')) ||
      (candidate.startsWith("'") && candidate.endsWith("'")) ||
      (candidate.startsWith('`') && candidate.endsWith('`'))
    ) {
      s = candidate;
    }
  }
  return s;
}

function tryUnwrapQuotedString(input: string): { ok: true; text: string; kind: 'json-string' } | { ok: false } {
  const s = stripTrailingPunctuation(input.trim());
  if (s.length < 2) return { ok: false };

  // Triple-quoted Python string: """...""" or '''...'''
  if ((s.startsWith('"""') && s.endsWith('"""') && s.length >= 6) || (s.startsWith("'''") && s.endsWith("'''") && s.length >= 6)) {
    const q = s[0] as '"' | "'";
    const inner = s.slice(3, -3);
    if (!ESCAPE_SIGNAL_RE.test(inner)) return { ok: false };
    return { ok: true, text: decodeEscapeBody(inner, q), kind: 'json-string' };
  }

  // Standard JSON double-quoted string (with JSON.parse first, fallback to tolerant decoder)
  if (s.startsWith('"') && s.endsWith('"')) {
    const inner = s.slice(1, -1);
    if (!ESCAPE_SIGNAL_RE.test(inner)) return { ok: false };
    try {
      const parsed = JSON.parse(s);
      if (typeof parsed === 'string') {
        return { ok: true, text: parsed, kind: 'json-string' };
      }
    } catch {
      // Tolerant fallback for double-quoted strings with unescaped newlines or \' escapes
      return { ok: true, text: decodeEscapeBody(inner, '"'), kind: 'json-string' };
    }
  }

  // Single-quoted JS/Python string or JS template literal
  if ((s.startsWith("'") && s.endsWith("'")) || (s.startsWith('`') && s.endsWith('`'))) {
    const q = s[0] as "'" | '`';
    const inner = s.slice(1, -1);
    if (!ESCAPE_SIGNAL_RE.test(inner)) return { ok: false };
    return { ok: true, text: decodeEscapeBody(inner, q), kind: 'json-string' };
  }

  return { ok: false };
}

/**
 * Heuristic check for whether a user selection looks like an escaped string literal
 * (safe for auto-triggering a floating render popup without firing on normal prose/code).
 */
export function looksLikeEscapedString(raw: string): boolean {
  const trimmed = raw.trim();
  if (trimmed.length < 4 || trimmed.length > 200_000) {
    return false;
  }
  const direct = tryUnwrapQuotedString(trimmed);
  if (direct.ok) {
    return true;
  }
  // Selected `"key": "...\n..."` property line
  const kv = KEY_VALUE_STRING_RE.exec(trimmed);
  if (kv && tryUnwrapQuotedString(kv[1]).ok) {
    return true;
  }
  // Selected inside quotes without outer quotes: require literal `\n` or multiple `\"`/`\uXXXX` escapes
  if (RAW_NEWLINE_ESCAPE_RE.test(raw)) {
    return true;
  }
  const quoteOrUni = raw.match(/\\(?:"|u[0-9a-fA-F]{4})/g);
  return Boolean(quoteOrUni && quoteOrUni.length >= 2);
}

/** Unescapes a selected or standalone escaped string literal (quoted or unquoted). */
export function unescapeRichString(raw: string): DecodedRichText {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { decoded: false, kind: 'plain', text: raw };
  }

  // 1. Direct quoted string literal ("...", '...', `...`, """...""")
  const direct = tryUnwrapQuotedString(trimmed);
  if (direct.ok) {
    return { decoded: true, kind: direct.kind, text: direct.text.replace(/\r\n/g, '\n') };
  }

  // 2. Single JSON/JS key-value pair: "system_prompt": "\n### 0. ..."
  const kv = KEY_VALUE_STRING_RE.exec(trimmed);
  if (kv) {
    const val = tryUnwrapQuotedString(kv[1]);
    if (val.ok) {
      return { decoded: true, kind: val.kind, text: val.text.replace(/\r\n/g, '\n') };
    }
  }

  // 3. Unquoted text containing literal escape sequences (\n, \t, \", \uXXXX)
  if (looksLikeEscapedString(raw)) {
    const decoded = decodeEscapeBody(raw).replace(/\r\n/g, '\n');
    if (decoded !== raw) {
      return { decoded: true, kind: 'escaped-text', text: decoded };
    }
  }

  return { decoded: false, kind: 'plain', text: raw };
}

function hasMultilineStringValue(val: unknown, depth = 0): boolean {
  if (depth > 6 || val == null) return false;
  if (typeof val === 'string') return val.includes('\n');
  if (Array.isArray(val)) return val.some((item) => hasMultilineStringValue(item, depth + 1));
  if (typeof val === 'object') {
    return Object.values(val as Record<string, unknown>).some((v) => hasMultilineStringValue(v, depth + 1));
  }
  return false;
}

function formatJsonValueAsMarkdown(val: unknown, depth = 2): string {
  if (typeof val === 'string') {
    return val.trim();
  }
  if (val == null || typeof val === 'number' || typeof val === 'boolean') {
    return `\`${String(val)}\``;
  }
  const headingPrefix = '#'.repeat(Math.min(6, depth));
  if (Array.isArray(val)) {
    const blocks: string[] = [];
    for (let i = 0; i < val.length; i++) {
      const item = val[i];
      if (item && typeof item === 'object' && !Array.isArray(item)) {
        const rec = item as Record<string, unknown>;
        const role = typeof rec.role === 'string' ? ` · ${rec.role}` : '';
        if (typeof rec.content === 'string' && rec.content.includes('\n')) {
          blocks.push(`${headingPrefix} [${i}]${role}\n\n${rec.content.trim()}`);
          const rest = Object.entries(rec).filter(([k]) => k !== 'role' && k !== 'content');
          if (rest.length) {
            blocks.push('```json\n' + JSON.stringify(Object.fromEntries(rest), null, 2) + '\n```');
          }
          continue;
        }
      }
      if (hasMultilineStringValue(item)) {
        blocks.push(`${headingPrefix} [${i}]\n\n${formatJsonValueAsMarkdown(item, depth + 1)}`);
      } else {
        blocks.push(`${headingPrefix} [${i}]\n\n\`\`\`json\n${JSON.stringify(item, null, 2)}\n\`\`\``);
      }
    }
    return blocks.join('\n\n');
  }
  const entries = Object.entries(val as Record<string, unknown>);
  const parts: string[] = [];
  for (const [k, v] of entries) {
    if (typeof v === 'string' && v.includes('\n')) {
      parts.push(`${headingPrefix} ${k}\n\n${v.trim()}`);
    } else if (hasMultilineStringValue(v)) {
      parts.push(`${headingPrefix} ${k}\n\n${formatJsonValueAsMarkdown(v, depth + 1)}`);
    } else if (v && typeof v === 'object') {
      parts.push(`${headingPrefix} ${k}\n\n\`\`\`json\n${JSON.stringify(v, null, 2)}\n\`\`\``);
    } else {
      parts.push(`- **${k}**: \`${String(v)}\``);
    }
  }
  return parts.join('\n\n');
}

/**
 * Decodes a whole `.txt` / `.text` / `.log` / `.prompt` / `.json` document for Markdown rendering.
 * Handles top-level JSON strings, raw escaped prompt strings, and JSON objects/arrays containing
 * multi-line prompt strings.
 */
export function decodeTextFileForRender(source: string): DecodedRichText {
  const trimmed = source.trim();
  if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (hasMultilineStringValue(parsed)) {
        return {
          decoded: true,
          kind: 'json-prompts',
          text: formatJsonValueAsMarkdown(parsed, 2),
        };
      }
      return { decoded: false, kind: 'plain', text: source };
    } catch {
      // Not valid JSON; fall through to escaped-string decoding.
    }
  }

  return unescapeRichString(source);
}

// ---------------------------------------------------------------- lightweight XSS-safe Markdown -> HTML

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function renderInline(raw: string): string {
  // Protect inline code spans first so JSON like `{"task": [...]}` is never touched by bold/italic rules.
  const codeSpans: string[] = [];
  const withPlaceholders = raw.replace(/`([^`\n]+)`/g, (_, code: string) => {
    const idx = codeSpans.length;
    codeSpans.push(`<code>${escapeHtml(code)}</code>`);
    return `\u0000CODE${idx}\u0000`;
  });

  let html = escapeHtml(withPlaceholders)
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/__([^_]+)__/g, '<strong>$1</strong>')
    .replace(/~~([^~]+)~~/g, '<del>$1</del>')
    .replace(/(^|[\s(（【「『])\*([^*\s][^*]*?)\*(?=[\s.,;:!?)\]）】」』]|$)/g, '$1<em>$2</em>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');

  html = html.replace(/\u0000CODE(\d+)\u0000/g, (_, i: string) => codeSpans[Number(i)] ?? '');
  return html;
}

/**
 * Renders Markdown (headings, nested ordered/unordered lists, fenced code blocks,
 * blockquotes, GFM tables, horizontal rules, inline code/bold/italic) into clean, XSS-safe HTML.
 */
export function renderSimpleMarkdownHtml(md: string): string {
  const lines = md.replace(/\r\n/g, '\n').split('\n');
  const out: string[] = [];
  let i = 0;

  const isTableSep = (line: string) => /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(line);
  const splitRow = (line: string) =>
    line
      .trim()
      .replace(/^\|/, '')
      .replace(/\|$/, '')
      .split('|')
      .map((c) => c.trim());

  while (i < lines.length) {
    const line = lines[i];

    if (!line.trim()) {
      i++;
      continue;
    }

    // Fenced code block
    const fence = /^(\s*)(`{3,}|~{3,})\s*([^\s]*)\s*$/.exec(line);
    if (fence) {
      const marker = fence[2][0];
      const minLen = fence[2].length;
      const lang = fence[3] ? ` class="language-${escapeHtml(fence[3])}"` : '';
      const codeLines: string[] = [];
      i++;
      while (i < lines.length) {
        const closeRe = new RegExp(`^\\s*${marker}{${minLen},}\\s*$`);
        if (closeRe.test(lines[i])) {
          i++;
          break;
        }
        codeLines.push(lines[i]);
        i++;
      }
      out.push(`<pre><code${lang}>${escapeHtml(codeLines.join('\n'))}</code></pre>`);
      continue;
    }

    // Horizontal rule
    if (/^\s*(?:[-*_]\s*){3,}$/.test(line)) {
      out.push('<hr>');
      i++;
      continue;
    }

    // ATX Heading
    const heading = /^\s*(#{1,6})\s+(.+?)\s*#*$/.exec(line);
    if (heading) {
      const level = heading[1].length;
      out.push(`<h${level}>${renderInline(heading[2])}</h${level}>`);
      i++;
      continue;
    }

    // Blockquote
    if (/^\s*>\s?/.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^\s*>\s?/, ''));
        i++;
      }
      out.push(`<blockquote>${renderSimpleMarkdownHtml(quoteLines.join('\n'))}</blockquote>`);
      continue;
    }

    // GFM Table
    if (line.includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1])) {
      const headers = splitRow(line);
      i += 2;
      const bodyRows: string[][] = [];
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) {
        bodyRows.push(splitRow(lines[i]));
        i++;
      }
      const thead = `<thead><tr>${headers.map((h) => `<th>${renderInline(h)}</th>`).join('')}</tr></thead>`;
      const tbody = `<tbody>${bodyRows
        .map((r) => `<tr>${headers.map((_, ci) => `<td>${renderInline(r[ci] ?? '')}</td>`).join('')}</tr>`)
        .join('')}</tbody>`;
      out.push(`<table>${thead}${tbody}</table>`);
      continue;
    }

    // Nested unordered / ordered list
    const listMatch = /^(\s*)([-*+]|\d+\.)\s+(.*)$/.exec(line);
    if (listMatch) {
      const listHtml: string[] = [];
      const stack: { indent: number; tag: 'ul' | 'ol' }[] = [];
      while (i < lines.length) {
        const m = /^(\s*)([-*+]|\d+\.)\s+(.*)$/.exec(lines[i]);
        if (!m) break;
        const indent = m[1].replace(/\t/g, '  ').length;
        const tag: 'ul' | 'ol' = /\d+\./.test(m[2]) ? 'ol' : 'ul';
        while (stack.length > 0 && indent < stack[stack.length - 1].indent) {
          listHtml.push(`</li></${stack.pop()!.tag}>`);
        }
        if (stack.length === 0 || indent > stack[stack.length - 1].indent) {
          stack.push({ indent, tag });
          listHtml.push(`<${tag}><li>${renderInline(m[3])}`);
        } else {
          if (stack[stack.length - 1].tag !== tag) {
            listHtml.push(`</li></${stack.pop()!.tag}>`);
            stack.push({ indent, tag });
            listHtml.push(`<${tag}><li>${renderInline(m[3])}`);
          } else {
            listHtml.push(`</li><li>${renderInline(m[3])}`);
          }
        }
        i++;
      }
      while (stack.length > 0) {
        listHtml.push(`</li></${stack.pop()!.tag}>`);
      }
      out.push(listHtml.join(''));
      continue;
    }

    // Paragraph (collect consecutive plain lines)
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^\s*(#{1,6}\s+|>\s?|(`{3,}|~{3,})|([-*+]|\d+\.)\s+|(?:[-*_]\s*){3,}$)/.test(lines[i]) &&
      !(lines[i].includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1]))
    ) {
      paraLines.push(lines[i]);
      i++;
    }
    out.push(`<p>${paraLines.map((l) => renderInline(l)).join('<br>')}</p>`);
  }

  return out.join('\n');
}
