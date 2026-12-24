// Performance benchmark with budgets: `npm run bench`. Large generated documents through the
// real host-side code paths. Message sizes are deterministic and checked tightly; times depend
// on the machine and have generous budgets, so CI catches real regressions, not noise.
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { CsvSession } from '../../src/host/csv/csvSession';
import { applyEdits } from '../../src/host/csv/csvParser';
import { loadWorkbook } from '../../src/host/excel/reader';
import { readXlsxFast } from '../../src/host/excel/fastReader';
import { MarkdownPreviewSession } from '../../src/host/markdown/session';
import { MarkdownRenderer } from '../../src/host/markdown/renderer';
import { OfficeSession } from '../../src/host/office/officeSession';
import { rowsToXlsx } from '../../src/host/spreadsheet';

interface Metric {
  name: string;
  value: number;
  unit: 'ms' | 'bytes' | 'x';
  /** Fails above this. */
  budget: number;
  /** For reference: the same measurement before the incremental pipelines (2026-12). */
  before?: string;
}

const metrics: Metric[] = [];
const size = (m: unknown) => JSON.stringify(m).length;
function time<T>(f: () => T): [T, number] {
  const t = performance.now();
  const out = f();
  return [out, performance.now() - t];
}
async function timeAsync<T>(f: () => Promise<T>): Promise<[T, number]> {
  const t = performance.now();
  const out = await f();
  return [out, performance.now() - t];
}
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[xs.length >> 1];

// ---------------------------------------------------------------- Markdown

function markdownDoc(sections: number): string {
  const parts = ['---\ntitle: bench\n---\n# Bench'];
  for (let i = 0; i < sections; i++) {
    parts.push(
      `## Section ${i}\n\nParagraph with **bold**, *em*, \`code\`, a [link](#section-${i}) and math $a^2+b^2=c^2$.\n\n- item one\n- item two [^${i}]\n\n| a | b | c |\n|---|---|---|\n| ${i} | x | y |\n\n\`\`\`ts\nconst x${i} = ${i};\nfunction f${i}(a: number) { return a * ${i}; }\n\`\`\`\n\n[^${i}]: Footnote ${i}.\n`,
    );
  }
  return parts.join('\n');
}

function benchMarkdown() {
  let text = markdownDoc(2000);
  const [, full] = time(() => new MarkdownRenderer().render(text));
  metrics.push({ name: 'markdown 0.5 MB: full render', value: full, unit: 'ms', budget: 3000, before: '1703 ms' });
  const session = new MarkdownPreviewSession();
  const [first, cold] = time(() => [...session.update(text, false, Infinity)].flat());
  metrics.push({ name: 'markdown 0.5 MB: first render (incremental)', value: cold, unit: 'ms', budget: 3000 });
  metrics.push({ name: 'markdown 0.5 MB: first render, messages', value: first.length, unit: 'x', budget: 60 });

  const typing: number[] = [];
  let typingBytes = 0;
  const lines: number[] = [];
  let linesBytes = 0;
  for (let k = 0; k < 30; k++) {
    const at = text.indexOf('Paragraph with', (k * 9973) % (text.length - 1000)) + 10;
    text = text.slice(0, at) + 'x' + text.slice(at);
    const [m, ms] = time(() => [...session.update(text, false, Infinity)].flat());
    typing.push(ms);
    typingBytes = Math.max(typingBytes, size(m));
    const nl = text.indexOf('\n\n', at);
    text = text.slice(0, nl) + `\n\nNew paragraph ${k}` + text.slice(nl);
    const [m2, ms2] = time(() => [...session.update(text, false, Infinity)].flat());
    lines.push(ms2);
    linesBytes = Math.max(linesBytes, size(m2) - size((m2[0] as { ops: { insert: { html: string }[] }[] }).ops.at(-1)?.insert ?? []));
  }
  metrics.push({ name: 'markdown 0.5 MB: keystroke, median', value: median(typing), unit: 'ms', budget: 150, before: '714 ms' });
  metrics.push({ name: 'markdown 0.5 MB: keystroke, largest message', value: typingBytes, unit: 'bytes', budget: 4096, before: '6.8 MB' });
  metrics.push({ name: 'markdown 0.5 MB: new paragraph, median', value: median(lines), unit: 'ms', budget: 150 });
  metrics.push({ name: 'markdown 0.5 MB: new paragraph, message without footnotes', value: linesBytes, unit: 'bytes', budget: 200_000 });
}

// ---------------------------------------------------------------- CSV

function benchCsv() {
  const rows = ['id,name,city,date,amount,qty,status,note'];
  for (let i = 0; i < 200_000; i++) {
    rows.push(`${i},用户${i},City ${i % 97},2024-01-01,${(i * 13.37).toFixed(2)},${i % 50},ok,"note, with comma ${i}"`);
  }
  const text = rows.join('\n') + '\n';
  const session = new CsvSession('big.csv', 'auto');
  const [, parse] = time(() => session.setText(text));
  metrics.push({ name: 'csv 200k rows: parse', value: parse, unit: 'ms', budget: 1500, before: '99.5 ms' });
  const at = text.indexOf('用户100000,') + 2;
  const [edit, editMs] = time(() => session.setText(text.slice(0, at) + 'X' + text.slice(at)));
  metrics.push({ name: 'csv 200k rows: cell edit', value: editMs, unit: 'ms', budget: 300, before: '59.5 ms' });
  metrics.push({ name: 'csv 200k rows: cell edit message', value: size(edit), unit: 'bytes', budget: 1024 });
  const [ins, insMs] = time(() => session.setText(applyEdits(session.currentText, session.structure('insertRow', 100_000, 1))));
  metrics.push({ name: 'csv 200k rows: insert row', value: insMs, unit: 'ms', budget: 300, before: '74 ms' });
  metrics.push({ name: 'csv 200k rows: insert row message', value: size(ins), unit: 'bytes', budget: 1024, before: '17.8 MB' });
}

// ---------------------------------------------------------------- xlsx

async function benchXlsx() {
  const rows: string[][] = [['id', 'name', 'city', 'amount', 'qty', 'status']];
  for (let i = 0; i < 100_000; i++) {
    rows.push([String(i), `用户${i}`, `City ${i % 97}`, (i * 13.37).toFixed(2), String(i % 50), i % 3 ? 'ok' : 'pending']);
  }
  const bytes = await rowsToXlsx(rows, 'bench');
  metrics.push({ name: 'xlsx 100k rows: streaming reader used', value: readXlsxFast(bytes) ? 1 : 0, unit: 'x', budget: 1 });
  const [, open] = await timeAsync(async () => (await loadWorkbook(bytes, 'big.xlsx')).sheets[0].model);
  metrics.push({ name: 'xlsx 100k rows: open + sheet model', value: open, unit: 'ms', budget: 6000, before: '2651 ms (open only)' });
}

// ---------------------------------------------------------------- PDF

async function benchPdf() {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let p = 0; p < 500; p++) {
    doc.addPage([595, 842]).drawText(`Page ${p + 1}`, { x: 50, y: 790, size: 22, font });
  }
  const bytes = await doc.save();
  const [session, open] = await timeAsync(() => OfficeSession.open('pdf', bytes, 'big.pdf'));
  session.loadMessage();
  metrics.push({ name: 'pdf 500 pages: host ready to send', value: open, unit: 'ms', budget: 100 });
  const [, notes] = await timeAsync(() => session.commentsMessage());
  metrics.push({ name: 'pdf 500 pages: annotations read (after)', value: notes, unit: 'ms', budget: 3000 });
}

async function main() {
  benchMarkdown();
  benchCsv();
  await benchXlsx();
  await benchPdf();
  let failed = 0;
  const pad = Math.max(...metrics.map((m) => m.name.length));
  for (const m of metrics) {
    const value = m.unit === 'ms' ? m.value.toFixed(1) : String(Math.round(m.value));
    const over = m.unit === 'x' && m.name.includes('used') ? m.value < m.budget : m.value > m.budget;
    failed += over ? 1 : 0;
    console.log(
      `${over ? 'FAIL' : ' ok '}  ${m.name.padEnd(pad)}  ${value.padStart(9)} ${m.unit.padEnd(5)} budget ${m.budget}${m.before ? `   (before: ${m.before})` : ''}`,
    );
  }
  if (failed) {
    console.error(`\n${failed} metric(s) over budget`);
    process.exit(1);
  }
}

void main();
