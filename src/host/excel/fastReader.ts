// Streaming .xlsx reader for large workbooks. ExcelJS builds a full object model for every cell
// (seconds and over a gigabyte for 100k rows); this reads the same XML parts directly and hands
// reader.ts the same values, formulas and styles ExcelJS would, so the sheet model built from
// either is identical (checked cell for cell by the unit tests).
//
// It mirrors ExcelJS's reading rules, including its quirks (a cell with style 0 has no style,
// formula results that are 0/false/"" are dropped, numbers in date formats become dates...).
// Whenever a workbook uses something it does not mirror exactly (hyperlinks, inline rich text,
// overlapping merges, namespaced tags...), it returns undefined and ExcelJS reads the file.
import { strFromU8, unzipSync } from 'fflate';
// Small CommonJS modules of ExcelJS itself, so shared formulas and built-in formats match exactly.
import defaultNumFormats from 'exceljs/lib/xlsx/defaultnumformats';
import { slideFormula } from 'exceljs/lib/utils/shared-formula';

interface ColorModel {
  argb?: string;
  theme?: number;
  tint?: number;
  indexed?: number;
}

export interface StyleModel {
  numFmt?: string;
  font?: Record<string, unknown>;
  fill?: Record<string, unknown>;
  border?: Record<string, unknown>;
  alignment?: Record<string, unknown>;
}

/** What reader.ts reads from a cell: the shape of an ExcelJS cell's getters. */
export interface FastCell {
  value: unknown;
  numFmt?: string;
  formula?: string;
  /** Formula cells: the cached result, including 0, false and "". */
  result?: unknown;
  font?: unknown;
  fill?: unknown;
  alignment?: unknown;
  border?: unknown;
  /** ExcelJS: covered by a merge but not its top-left cell. */
  mergeSlave?: boolean;
  /** ExcelJS "Null" cell: styled, no value. Counted in the row's width, never listed. */
  empty?: boolean;
  address: string;
}

export interface FastSheet {
  name: string;
  /** Row number (1-based) -> cells by column number (1-based). */
  rows: Map<number, Map<number, FastCell>>;
  rowHeights: Map<number, number>;
  merges: { top: number; left: number; bottom: number; right: number }[];
  /** Column number (1-based) -> width, as ExcelJS's Column.fromModel resolves `<cols>`. */
  colWidths: (number | undefined)[];
  view?: { state: string; xSplit: number; ySplit: number };
}

export interface FastWorkbook {
  date1904: boolean;
  sheets: FastSheet[];
}

/** Thrown internally for anything ExcelJS would read differently (or fail on). */
class Unsupported extends Error {}
const bail = (why: string): never => {
  throw new Unsupported(why);
};

// ---------------------------------------------------------------- XML basics

const ENTITY = /&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos|[^;\s&]*);/g;

/** Entity decoding plus XML end-of-line handling, as the SAX parser does for text. */
function decodeText(raw: string): string {
  let s = raw.includes('\r') ? raw.replace(/\r\n?/g, '\n') : raw;
  if (s.includes('&')) {
    s = s.replace(ENTITY, (_, e: string) => {
      switch (e) {
        case 'amp':
          return '&';
        case 'lt':
          return '<';
        case 'gt':
          return '>';
        case 'quot':
          return '"';
        case 'apos':
          return "'";
      }
      if (e[0] === '#') {
        const code = e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return String.fromCodePoint(code);
      }
      return bail(`entity &${e};`);
    });
  }
  return s;
}

/** Attribute values are normalised too: whitespace characters become spaces. */
function decodeAttr(raw: string): string {
  return decodeText(raw.replace(/[\t\n\r]/g, ' '));
}

const isSpaceCode = (c: number) => c === 32 || c === 9 || c === 10 || c === 13;

/** Attributes of a tag (the text after its name), as the XML parser reads them. */
function attrs(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  const n = tag.length;
  let i = 0;
  for (;;) {
    while (i < n && isSpaceCode(tag.charCodeAt(i))) i++;
    if (i >= n || tag.charCodeAt(i) === 47 /* / */) return out;
    const nameStart = i;
    while (i < n) {
      const c = tag.charCodeAt(i);
      if (c === 61 /* = */ || isSpaceCode(c) || c === 47 || c === 62) break;
      i++;
    }
    const name = tag.slice(nameStart, i);
    while (i < n && isSpaceCode(tag.charCodeAt(i))) i++;
    if (tag.charCodeAt(i) !== 61) bail(`attribute ${name} without value`);
    i++;
    while (i < n && isSpaceCode(tag.charCodeAt(i))) i++;
    const quote = tag[i];
    if (quote !== '"' && quote !== "'") bail('unquoted attribute');
    const end = tag.indexOf(quote, i + 1);
    if (end < 0) bail('unterminated attribute');
    const raw = tag.slice(i + 1, end);
    out[name] = raw.includes('&') || raw.includes('\t') || raw.includes('\n') || raw.includes('\r') ? decodeAttr(raw) : raw;
    i = end + 1;
  }
}

interface Tag {
  name: string;
  close: boolean;
  selfClosing: boolean;
  /** Raw text inside the tag after its name (attributes). */
  rest: string;
  /** Text between the previous tag and this one. */
  text: string;
}

/** Iterates the tags of an XML document (comments, PIs and doctype skipped). */
function* tags(xml: string, from = 0): Generator<Tag> {
  let pos = from;
  let textStart = from;
  for (;;) {
    const lt = xml.indexOf('<', pos);
    if (lt < 0) {
      return;
    }
    const c = xml.charCodeAt(lt + 1);
    if (c === 33 /* ! */) {
      if (xml.startsWith('<!--', lt)) {
        const end = xml.indexOf('-->', lt + 4);
        if (end < 0) bail('comment');
        pos = end + 3;
      } else if (xml.startsWith('<![CDATA[', lt)) {
        bail('cdata');
      } else {
        pos = xml.indexOf('>', lt) + 1 || bail('doctype');
      }
      continue;
    }
    if (c === 63 /* ? */) {
      pos = xml.indexOf('?>', lt) + 2 || bail('pi');
      continue;
    }
    // Find the end of the tag: the first ">" outside quoted attribute values.
    let i = lt + 1;
    let quote = 0;
    const len = xml.length;
    for (; i < len; i++) {
      const ch = xml.charCodeAt(i);
      if (quote) {
        if (ch === quote) quote = 0;
      } else if (ch === 62 /* > */) {
        break;
      } else if (ch === 34 || ch === 39) {
        quote = ch;
      }
    }
    if (i >= len) bail('unterminated tag');
    const text = xml.slice(textStart, lt);
    const close = c === 47; /* / */
    const body = xml.slice(close ? lt + 2 : lt + 1, i);
    const selfClosing = !close && body.endsWith('/');
    let n = 0;
    while (n < body.length) {
      const ch = body.charCodeAt(n);
      if (ch === 47 || isSpaceCode(ch)) break;
      n++;
    }
    const name = body.slice(0, n);
    pos = i + 1;
    textStart = pos;
    yield { name, close, selfClosing, rest: selfClosing ? body.slice(n, -1) : body.slice(n), text };
  }
}

/**
 * A namespace prefix on an element this reader interprets: ExcelJS matches names literally and
 * would read such a file differently. Prefixed extension elements (x14:…, mc:…) are fine.
 */
function prefixed(name: string, significant: Set<string>): void {
  const colon = name.indexOf(':');
  if (colon >= 0 && significant.has(name.slice(colon + 1))) bail(`prefixed <${name}>`);
}

const STYLE_NAMES = new Set(['styleSheet', 'numFmts', 'numFmt', 'fonts', 'font', 'fills', 'fill', 'patternFill', 'fgColor', 'bgColor', 'borders', 'border', 'left', 'right', 'top', 'bottom', 'color', 'cellXfs', 'xf', 'alignment', 'b', 'i', 'u', 'sz']);
const STRING_NAMES = new Set(['sst', 'si', 't', 'r', 'rPh']);
const SHEET_NAMES = new Set(['worksheet', 'sheetData', 'row', 'c', 'v', 'f', 'is', 't', 'r', 'col', 'cols', 'sheetView', 'pane', 'mergeCell', 'hyperlink']);

function parseBoolean(v: string | undefined): boolean {
  return v === 'true' || v === '1';
}

// ---------------------------------------------------------------- parts

function decodeColor(a: Record<string, string>): ColorModel | undefined {
  if (a.rgb) return { argb: a.rgb };
  if (a.theme) {
    const m: ColorModel = { theme: parseInt(a.theme, 10) };
    if (a.tint) m.tint = parseFloat(a.tint);
    return m;
  }
  if (a.indexed) return { indexed: parseInt(a.indexed, 10) };
  return undefined;
}

const FONT_CHILDREN = new Set(['b', 'i', 'u', 'charset', 'color', 'condense', 'extend', 'family', 'outline', 'vertAlign', 'scheme', 'shadow', 'strike', 'sz', 'name']);
const FONT_BOOLEAN: Record<string, string> = { b: 'bold', i: 'italic', strike: 'strike', outline: 'outline', shadow: 'shadow', condense: 'condense', extend: 'extend' };

interface Styles {
  get(id: number): StyleModel | null;
}

function parseStyles(xml: string | undefined): Styles {
  const numFmts = new Map<number, string>();
  const fonts: Record<string, unknown>[] = [];
  const fills: Record<string, unknown>[] = [];
  const borders: Record<string, unknown>[] = [];
  const xfs: { numFmtId: number; fontId: number; fillId: number; borderId: number; alignment?: Record<string, unknown> }[] = [];
  if (xml) {
    let section = '';
    let font: Record<string, unknown> | undefined;
    let fill: Record<string, unknown> | undefined;
    let border: Record<string, unknown> | undefined;
    let edge: { name: string; model?: Record<string, unknown> } | undefined;
    let xf: (typeof xfs)[number] | undefined;
    let fillColor = '';
    for (const t of tags(xml)) {
      prefixed(t.name, STYLE_NAMES);
      if (t.close) {
        if (t.name === section) section = '';
        else if (t.name === 'font' && font) (fonts.push(font), (font = undefined));
        else if (t.name === 'fill' && fill) (fills.push(fill), (fill = undefined));
        else if (t.name === 'border' && border) (borders.push(border), (border = undefined));
        else if (edge && t.name === edge.name) {
          if (edge.model) border![edge.name] = edge.model;
          edge = undefined;
        } else if (t.name === 'xf' && xf) (xfs.push(xf), (xf = undefined));
        continue;
      }
      const a = attrs(t.rest);
      if (!section) {
        if (['numFmts', 'fonts', 'fills', 'borders', 'cellXfs', 'cellStyleXfs', 'dxfs', 'cellStyles', 'colors', 'tableStyles', 'extLst'].includes(t.name) && !t.selfClosing) {
          section = t.name;
        }
        continue;
      }
      switch (section) {
        case 'numFmts':
          if (t.name === 'numFmt') numFmts.set(parseInt(a.numFmtId, 10), a.formatCode);
          break;
        case 'fonts':
          if (t.name === 'font') {
            font = {};
            if (t.selfClosing) (fonts.push(font), (font = undefined));
          } else if (font) {
            if (!FONT_CHILDREN.has(t.name)) bail(`font <${t.name}>`);
            if (FONT_BOOLEAN[t.name]) font[FONT_BOOLEAN[t.name]] = true;
            else if (t.name === 'u') font.underline = a.val || true;
            else if (t.name === 'sz') font.size = parseInt(a.val, 10);
            else if (t.name === 'color') font.color = decodeColor(a);
            else if (t.name === 'name' || t.name === 'rFont') font.name = a.val;
            else if (t.name === 'family') font.family = parseInt(a.val, 10);
            else if (t.name === 'charset') font.charset = parseInt(a.val, 10);
            else if (t.name === 'scheme' || t.name === 'vertAlign') font[t.name] = a.val;
          }
          break;
        case 'fills':
          if (t.name === 'fill') {
            fill = {};
            if (t.selfClosing) (fills.push(fill), (fill = undefined));
          } else if (fill && t.name === 'patternFill') {
            fill.type = 'pattern';
            fill.pattern = a.patternType;
          } else if (fill && t.name === 'gradientFill') {
            fill.type = 'gradient';
          } else if (fill && !['fgColor', 'bgColor', 'stop', 'color'].includes(t.name)) {
            bail(`fill <${t.name}>`);
          } else if (fill && fill.type === 'pattern' && (t.name === 'fgColor' || t.name === 'bgColor')) {
            fillColor = t.name;
            const color = decodeColor(a);
            if (color) fill[fillColor] = color;
          }
          break;
        case 'borders':
          if (t.name === 'border') {
            border = {};
            if (t.selfClosing) (borders.push(border), (border = undefined));
          } else if (border && ['left', 'right', 'top', 'bottom', 'diagonal'].includes(t.name)) {
            // ExcelJS knows these five edges only ("start"/"end" are ignored).
            edge = { name: t.name, model: a.style ? { style: a.style } : undefined };
            if (t.selfClosing) {
              if (edge.model) border[edge.name] = edge.model;
              edge = undefined;
            }
          } else if (border && t.name !== 'color') {
            bail(`border <${t.name}>`); // ExcelJS loses track of the edges after an unknown one
          } else if (edge && t.name === 'color') {
            const color = decodeColor(a);
            if (color) edge.model = { ...(edge.model ?? {}), color };
          }
          break;
        case 'cellXfs':
          if (t.name === 'xf') {
            xf = { numFmtId: parseInt(a.numFmtId, 10), fontId: parseInt(a.fontId, 10), fillId: parseInt(a.fillId, 10), borderId: parseInt(a.borderId, 10) };
            if (t.selfClosing) (xfs.push(xf), (xf = undefined));
          } else if (xf && t.name !== 'alignment' && t.name !== 'protection') {
            bail(`xf <${t.name}>`);
          } else if (xf && t.name === 'alignment') {
            const m: Record<string, unknown> = {};
            let valid = false;
            const add = (present: string | undefined, prop: string, value: unknown) => {
              if (present) {
                m[prop] = value;
                valid = true;
              }
            };
            add(a.horizontal, 'horizontal', a.horizontal);
            add(a.vertical, 'vertical', a.vertical === 'center' ? 'middle' : a.vertical);
            add(a.wrapText, 'wrapText', parseBoolean(a.wrapText));
            add(a.shrinkToFit, 'shrinkToFit', parseBoolean(a.shrinkToFit));
            add(a.indent, 'indent', parseInt(a.indent, 10));
            add(a.textRotation, 'textRotation', a.textRotation);
            add(a.readingOrder, 'readingOrder', a.readingOrder);
            if (valid) xf.alignment = m;
          }
          break;
      }
    }
  }
  const cache = new Map<number, StyleModel | null>();
  return {
    get(id) {
      let model = cache.get(id);
      if (model !== undefined) return model;
      const xf = xfs[id];
      model = null;
      if (xf) {
        model = {};
        if (xf.numFmtId) {
          const fmt = numFmts.get(xf.numFmtId) ?? (defaultNumFormats as Record<number, { f?: string }>)[xf.numFmtId]?.f;
          if (fmt) model.numFmt = fmt;
        }
        if (xf.fontId || xf.fontId === 0) fonts[xf.fontId] && (model.font = fonts[xf.fontId]);
        if (xf.borderId || xf.borderId === 0) borders[xf.borderId] && (model.border = borders[xf.borderId]);
        if (xf.fillId || xf.fillId === 0) fills[xf.fillId] && (model.fill = fills[xf.fillId]);
        if (xf.alignment) model.alignment = xf.alignment;
      }
      cache.set(id, model);
      return model;
    },
  };
}

/** `_xHHHH_` escapes, decoded by ExcelJS in shared strings (not in cell text). */
const decodeEscapes = (s: string) => s.replace(/_x([0-9A-F]{4})_/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)));

function parseSharedStrings(xml: string | undefined): unknown[] {
  const out: unknown[] = [];
  if (!xml) return out;
  let si: { text?: string; rich?: { text: string }[]; empty: boolean } | undefined;
  let depth = ''; // 'rPh' while inside phonetic text (ignored)
  let inT = false;
  let inR = false;
  let tText: string[] = [];
  let runText = '';
  for (const t of tags(xml)) {
    if (inT && t.text) tText.push(t.text);
    prefixed(t.name, STRING_NAMES);
    if (t.close) {
      if (t.name === 't' && inT) {
        inT = false;
        const text = decodeEscapes(decodeText(tText.join('')));
        if (depth) {
          // phonetic run: ignored
        } else if (inR) {
          runText += text;
        } else if (si) {
          if (si.rich) bail('mixed string');
          si.text = text;
          si.empty = false;
        }
      } else if (t.name === 'r' && inR) {
        inR = false;
        if (si!.text !== undefined) bail('mixed string');
        (si!.rich ??= []).push({ text: runText });
        si!.empty = false;
      } else if (t.name === 'rPh') {
        depth = '';
      } else if (t.name === 'si' && si) {
        out.push(si.rich ? { richText: si.rich } : si.text !== undefined ? si.text : {});
        si = undefined;
      }
      continue;
    }
    if (t.name === 'si') {
      si = { empty: true };
      if (t.selfClosing) (out.push({}), (si = undefined));
    } else if (t.name === 'rPh' && !t.selfClosing) {
      depth = 'rPh';
    } else if (t.name === 'r' && !t.selfClosing) {
      inR = true;
      runText = '';
    } else if (t.name === 't') {
      if (t.selfClosing) {
        if (!depth && !inR && si) {
          si.text = '';
          si.empty = false;
        } else if (inR) {
          runText += '';
        }
      } else {
        inT = true;
        tText = [];
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------- dates

/** utils.isDateFmt of ExcelJS. */
function isDateFmt(fmt: string | undefined): boolean {
  if (!fmt) return false;
  return /[ymdhMsb]+/.test(fmt.replace(/\[[^\]]*]/g, '').replace(/"[^"]*"/g, ''));
}

function excelToDate(v: number, date1904: boolean): Date {
  return new Date(Math.round((v - 25569 + (date1904 ? 1462 : 0)) * 24 * 3600 * 1000));
}

/** utils.xmlDecode of ExcelJS (applied on top of the parser's own decoding for "str" cells). */
function xmlDecodeAgain(text: string): string {
  return text.replace(/&([a-z]*);/g, (c) =>
    c === '&lt;' ? '<' : c === '&gt;' ? '>' : c === '&amp;' ? '&' : c === '&apos;' ? "'" : c === '&quot;' ? '"' : c,
  );
}

// ---------------------------------------------------------------- worksheet

function colNumber(letters: string): number {
  let n = 0;
  for (let i = 0; i < letters.length; i++) n = n * 26 + (letters.charCodeAt(i) - 64);
  return n;
}

const ADDRESS = /^([A-Z]{1,3})([1-9][0-9]*)$/;

function decodeAddress(address: string): { row: number; col: number } {
  let col = 0;
  let i = 0;
  for (; i < address.length && i < 4; i++) {
    const c = address.charCodeAt(i);
    if (c < 65 || c > 90) break;
    col = col * 26 + (c - 64);
  }
  if (i === 0 || i > 3 || i >= address.length) {
    const m = ADDRESS.exec(address) ?? bail(`address ${address}`);
    return { col: colNumber(m[1]), row: parseInt(m[2], 10) };
  }
  let row = 0;
  for (let j = i; j < address.length; j++) {
    const c = address.charCodeAt(j);
    if (c < 48 || c > 57 || (j === i && c === 48)) bail(`address ${address}`);
    row = row * 10 + (c - 48);
  }
  return { col, row };
}

function parseSheet(name: string, xml: string, styles: Styles, strings: unknown[], date1904: boolean): FastSheet {
  if (/<hyperlink\b/.test(xml)) bail('hyperlinks');
  const rows = new Map<number, Map<number, FastCell>>();
  const rowHeights = new Map<number, number>();
  const merges: FastSheet['merges'] = [];
  const cols: { min: number; max: number; width?: number }[] = [];
  let view: FastSheet['view'];
  let sheetViews = 0;
  /** Shared formula master address by `si`. */
  const formulae = new Map<string, string>();
  const masters = new Map<string, FastCell>();

  let row: Map<number, FastCell> | undefined;
  let rowNumber = 0;
  // Current cell
  let cell: { address: string; t?: string; s?: number; formula?: string; shareType?: string; si?: string; ref?: string; value?: string } | undefined;
  let node = ''; // 'v' | 'f' | 't' while their text is being read
  let inIs = false;
  let inSheetData = false;

  const finishCell = () => {
    const c = cell!;
    cell = undefined;
    const { row: r, col } = decodeAddress(c.address);
    if (r !== rowNumber) bail('cell outside its row');
    const style = c.s ? styles.get(c.s) : null;
    const numFmt = style?.numFmt;
    let value: unknown;
    let formula: string | undefined;
    let formulaResult: unknown;
    const isFormula = Boolean(c.formula || c.shareType);
    if (isFormula) {
      let result: unknown;
      if (c.value !== undefined) {
        if (c.t === 'str') result = xmlDecodeAgain(c.value);
        else if (c.t === 'b') result = parseInt(c.value, 10) !== 0;
        else if (c.t === 'e') result = { error: c.value };
        else result = parseFloat(c.value);
      }
      if (result !== undefined && style && isDateFmt(numFmt)) result = excelToDate(result as number, date1904);
      formulaResult = result;
      let shareType = c.shareType;
      let sharedFormula: string | undefined;
      if (shareType === 'shared') {
        if (c.ref) {
          formulae.set(c.si!, c.address);
        } else {
          sharedFormula = formulae.get(c.si!);
          shareType = undefined;
          if (!sharedFormula) bail('shared formula before its master');
        }
      }
      // FormulaValue#value keeps truthy fields only.
      const v: Record<string, unknown> = {};
      if (c.formula) v.formula = c.formula;
      if (result) v.result = result;
      if (c.ref) v.ref = c.ref;
      if (shareType) v.shareType = shareType;
      if (sharedFormula) v.sharedFormula = sharedFormula;
      value = v;
      if (c.formula) {
        formula = c.formula;
      } else if (sharedFormula) {
        const master = masters.get(sharedFormula);
        if (!master?.formula) bail('shared formula master');
        formula = slideFormula(master!.formula!, sharedFormula, c.address);
      }
    } else if (c.value !== undefined) {
      switch (c.t) {
        case 's': {
          const index = parseInt(c.value, 10);
          if (!(index >= 0 && index < strings.length)) bail('shared string index');
          value = strings[index];
          break;
        }
        case 'str':
          value = xmlDecodeAgain(c.value);
          break;
        case 'inlineStr':
          value = c.value;
          break;
        case 'b':
          value = parseInt(c.value, 10) !== 0;
          break;
        case 'e':
          value = { error: c.value };
          break;
        default: {
          const n = parseFloat(c.value);
          value = style && isDateFmt(numFmt) ? excelToDate(n, date1904) : n;
        }
      }
    } else if (c.s) {
      // Styled but empty: an ExcelJS Null cell.
      const out: FastCell = { value: null, empty: true, address: c.address, numFmt, ...styleParts(style) };
      row!.set(col, out);
      return;
    } else {
      // ExcelJS "Merge" placeholder: not added to the row at all.
      return;
    }
    const out: FastCell = { value, numFmt, formula, address: c.address, ...styleParts(style) };
    if (isFormula) out.result = formulaResult;
    row!.set(col, out);
    if (formula) masters.set(c.address, out);
  };

  for (const t of tags(xml)) {
    if (node && t.text) {
      if (node === 'f') cell!.formula = (cell!.formula ?? '') + decodeText(t.text);
      else cell!.value = (cell!.value ?? '') + decodeText(t.text);
    }
    prefixed(t.name, SHEET_NAMES);
    if (t.close) {
      if (t.name === 'v' || t.name === 'f' || t.name === 't') node = '';
      else if (t.name === 'is') inIs = false;
      else if (t.name === 'c' && cell) finishCell();
      else if (t.name === 'row') row = undefined;
      else if (t.name === 'sheetData') inSheetData = false;
      continue;
    }
    if (inSheetData) {
      switch (t.name) {
        case 'row': {
          const a = attrs(t.rest);
          rowNumber = parseInt(a.r, 10);
          if (!(rowNumber > 0)) bail('row without number');
          row = new Map();
          rows.set(rowNumber, row); // a repeated row replaces the earlier one, as in ExcelJS
          if (a.ht) {
            const h = parseFloat(a.ht);
            if (h) rowHeights.set(rowNumber, h);
            else rowHeights.delete(rowNumber);
          } else {
            rowHeights.delete(rowNumber);
          }
          if (t.selfClosing) row = undefined;
          break;
        }
        case 'c': {
          if (!row) bail('cell outside a row');
          const a = attrs(t.rest);
          if (!a.r) bail('cell without address');
          cell = { address: a.r, t: a.t };
          if (a.s) cell.s = parseInt(a.s, 10);
          if (t.selfClosing) finishCell();
          break;
        }
        case 'f': {
          if (!cell) bail('formula outside a cell');
          const a = attrs(t.rest);
          cell!.si = a.si;
          cell!.shareType = a.t;
          cell!.ref = a.ref;
          if (!t.selfClosing) node = 'f';
          break;
        }
        case 'v':
          if (!cell) bail('value outside a cell');
          if (!t.selfClosing) node = 'v';
          break;
        case 'is':
          if (!t.selfClosing) inIs = true;
          break;
        case 't':
          if (!cell) bail('text outside a cell');
          if (!t.selfClosing) node = 't';
          break;
        case 'r':
        case 'rPh':
          if (inIs) bail('inline rich text');
          break;
        default:
          break;
      }
      continue;
    }
    switch (t.name) {
      case 'sheetData':
        if (!t.selfClosing) inSheetData = true;
        break;
      case 'col': {
        const a = attrs(t.rest);
        cols.push({
          min: parseInt(a.min || '0', 10),
          max: parseInt(a.max || '0', 10),
          width: a.width === undefined ? undefined : parseFloat(a.width || '0'),
        });
        break;
      }
      case 'sheetView':
        sheetViews++;
        break;
      case 'pane':
        if (sheetViews === 1 && !view) {
          const a = attrs(t.rest);
          view = {
            state: a.state === 'frozen' || a.state === 'frozenSplit' ? 'frozen' : 'split',
            xSplit: parseInt(a.xSplit || '0', 10),
            ySplit: parseInt(a.ySplit || '0', 10),
          };
        }
        break;
      case 'mergeCell': {
        const ref = attrs(t.rest).ref ?? bail('merge without range');
        const [from, to = from] = ref.split(':');
        const a = decodeAddress(from);
        const b = decodeAddress(to);
        merges.push({ top: Math.min(a.row, b.row), left: Math.min(a.col, b.col), bottom: Math.max(a.row, b.row), right: Math.max(a.col, b.col) });
        break;
      }
      default:
        break;
    }
  }

  // Merges: ExcelJS refuses overlapping ones (and then cannot read the file at all) and
  // creates a cell for every covered position.
  let covered = 0;
  for (let i = 0; i < merges.length; i++) {
    const m = merges[i];
    covered += (m.bottom - m.top + 1) * (m.right - m.left + 1);
    if (covered > 2_000_000) bail('huge merges');
    for (let j = 0; j < i; j++) {
      const o = merges[j];
      if (m.left <= o.right && m.right >= o.left && m.top <= o.bottom && m.bottom >= o.top) bail('overlapping merges');
    }
    for (let r = m.top; r <= m.bottom; r++) {
      let cells = rows.get(r);
      if (!cells) {
        cells = new Map();
        rows.set(r, cells);
      }
      for (let c = m.left; c <= m.right; c++) {
        const existing = cells.get(c);
        if (r === m.top && c === m.left) {
          if (!existing) cells.set(c, { value: null, empty: true, address: '' });
        } else {
          cells.set(c, { ...(existing ?? { value: null, address: '' }), mergeSlave: true, empty: false });
        }
      }
    }
  }

  // Column.fromModel: sorted by min, each col defines its range in turn.
  const colWidths: (number | undefined)[] = [];
  let count = 1;
  for (const col of [...cols].sort((p, q) => p.min - q.min)) {
    while (count < col.min) colWidths[count++] = undefined;
    // A defined column without a width has ExcelJS's default width.
    while (count <= col.max) colWidths[count++] = col.width !== undefined ? col.width : 9;
  }

  return { name, rows, rowHeights, merges, colWidths, view };
}

function styleParts(style: StyleModel | null | undefined): Pick<FastCell, 'font' | 'fill' | 'alignment' | 'border'> {
  return style ? { font: style.font, fill: style.fill, alignment: style.alignment, border: style.border } : {};
}

// ---------------------------------------------------------------- workbook

function resolveXlTarget(target: string): string {
  const clean = target.trim().replace(/\\/g, '/');
  if (clean.startsWith('/')) return clean.replace(/^\/+/, '');
  const parts = ['xl'];
  for (const seg of clean.split('/')) {
    if (seg === '..') parts.pop();
    else if (seg && seg !== '.') parts.push(seg);
  }
  return parts.join('/');
}

/** Why the last call declined (tests and diagnostics). */
export let lastDecline = '';

/** Reads an .xlsx the way reader.ts's ExcelJS path would; undefined when it must not try. */
export function readXlsxFast(bytes: Uint8Array): FastWorkbook | undefined {
  try {
    const files = unzipSync(bytes, {
      filter: (f) => /^\/?xl\/(?:workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|styles\.xml|worksheets\/[^/]+\.xml)$/i.test(f.name.replace(/\\/g, '/')),
    });
    const byLower = new Map<string, Uint8Array>();
    for (const [k, v] of Object.entries(files)) {
      byLower.set(k.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase(), v);
    }
    const text = (path: string) => {
      const data = byLower.get(path.toLowerCase());
      return data ? strFromU8(data) : undefined;
    };
    const workbook = text('xl/workbook.xml') ?? bail('workbook');
    const rels = text('xl/_rels/workbook.xml.rels') ?? bail('workbook rels');
    if (/<[A-Za-z]+:(?:sheet|workbookPr|Relationship)\b/.test(workbook + rels)) bail('namespaced workbook');

    const relTargets = new Map<string, { type: string; target: string }>();
    for (const t of tags(rels)) {
      if (!t.close && t.name === 'Relationship') {
        const a = attrs(t.rest);
        relTargets.set(a.Id, { type: (a.Type ?? '').toLowerCase(), target: a.Target ?? '' });
      }
    }
    let date1904 = false;
    const sheetRefs: { name: string; rId: string; id: string }[] = [];
    for (const t of tags(workbook)) {
      if (t.close) continue;
      if (t.name === 'workbookPr') date1904 = attrs(t.rest).date1904 === '1';
      if (t.name === 'sheet') {
        const a = attrs(t.rest);
        sheetRefs.push({ name: a.name ?? '', rId: a['r:id'] ?? bail('sheet without r:id'), id: a.sheetId ?? '' });
      }
    }
    if (new Set(sheetRefs.map((s) => s.id)).size !== sheetRefs.length) bail('duplicate sheet ids');
    const names = new Set<string>();
    for (const s of sheetRefs) {
      if (!s.name || s.name.length > 31 || /[*?:\\/[\]]/.test(s.name) || names.has(s.name.toLowerCase())) bail('sheet name');
      names.add(s.name.toLowerCase());
    }

    const styles = parseStyles(text('xl/styles.xml'));
    const strings = parseSharedStrings(text('xl/sharedStrings.xml'));
    const sheets: FastSheet[] = [];
    for (const ref of sheetRefs) {
      const rel = relTargets.get(ref.rId);
      if (!rel || !rel.type.endsWith('/worksheet')) continue; // chartsheets: skipped, as by ExcelJS
      const xml = text(resolveXlTarget(rel.target));
      if (xml === undefined) continue;
      sheets.push(parseSheet(ref.name, xml, styles, strings, date1904));
    }
    return { date1904, sheets };
  } catch (err) {
    // Unsupported: a construct read differently by ExcelJS. Anything else (malformed XML, …):
    // ExcelJS decides, as before.
    lastDecline = err instanceof Error ? err.message : String(err);
    return undefined;
  }
}
