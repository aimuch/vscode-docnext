// The streaming xlsx reader must give exactly what the ExcelJS path gives, or decline.
import ExcelJS from 'exceljs';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import { loadWorkbook } from '../../src/host/excel/reader';
import * as fastReader from '../../src/host/excel/fastReader';
const { readXlsxFast } = fastReader;

async function compare(bytes: Uint8Array, label: string): Promise<boolean> {
  const fast = readXlsxFast(bytes) !== undefined;
  if (!fast) {
    console.log(`${label}: declined (${fastReader.lastDecline})`);
  }
  const a = await loadWorkbook(bytes, 'book.xlsx', { fastReader: 'never' });
  const b = await loadWorkbook(bytes, 'book.xlsx', { fastReader: 'always' });
  expect(b.sheets.length, label).toBe(a.sheets.length);
  expect(b.editable, label).toBe(a.editable);
  a.sheets.forEach((sheet, i) => {
    const other = b.sheets[i];
    expect(other.name, `${label} name`).toBe(sheet.name);
    expect(Boolean(other.date1904), `${label} date1904`).toBe(Boolean(sheet.date1904));
    expect(other.model, `${label} sheet ${sheet.name}`).toEqual(sheet.model);
    expect([...other.numFmts], `${label} numFmts`).toEqual([...sheet.numFmts]);
    expect([...other.scalars], `${label} scalars`).toEqual([...sheet.scalars]);
  });
  return fast;
}

async function richWorkbook(date1904: boolean): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  if (date1904) {
    wb.properties.date1904 = true;
  }
  const ws = wb.addWorksheet('Data & 数据', { views: [{ state: 'frozen', xSplit: 1, ySplit: 2 }] });
  ws.columns = [{ width: 18 }, { width: 9.5 }, {}, { width: 30 }];
  ws.addRow(['Name', 'Qty', 'Price', 'When', 'Flag', 'Note']);
  for (let i = 0; i < 40; i++) {
    ws.addRow([`Item ${i} <&>`, i, i * 1.25, new Date(Date.UTC(2024, i % 12, 1 + (i % 27))), i % 2 === 0, i % 5 ? `n${i}` : null]);
  }
  ws.getColumn(3).numFmt = '"¥"#,##0.00';
  ws.getColumn(4).numFmt = 'yyyy"年"m"月"d"日"';
  ws.getCell('B5').numFmt = '0.00%';
  ws.getCell('B6').numFmt = '[h]:mm:ss';
  ws.getCell('A1').font = { bold: true, italic: true, underline: true, strike: true, size: 10.5, color: { theme: 4, tint: -0.25 } as never };
  ws.getCell('B1').font = { color: { argb: 'FF00AA00' }, size: 14 };
  ws.getCell('C1').fill = { type: 'pattern', pattern: 'solid', fgColor: { theme: 5, tint: 0.4 } as never };
  ws.getCell('D1').fill = { type: 'pattern', pattern: 'darkGrid', fgColor: { argb: 'FF112233' } };
  ws.getCell('E1').fill = { type: 'gradient', gradient: 'angle', degree: 0, stops: [{ position: 0, color: { argb: 'FF0000FF' } }, { position: 1, color: { argb: 'FFFFFFFF' } }] };
  ws.getCell('F1').border = { top: { style: 'thin' }, left: { style: 'medium', color: { argb: 'FFFF0000' } }, bottom: { style: 'double', color: { indexed: 10 } as never }, right: { style: 'dashDot' } };
  ws.getCell('A2').alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
  ws.getCell('B2').alignment = { horizontal: 'centerContinuous', vertical: 'top' };
  // Styled empty cells, a value with style 0, a far column.
  ws.getCell('H3').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEEEEEE' } };
  ws.getCell('K50').value = 'far';
  ws.getRow(7).height = 30;
  ws.getRow(60).height = 22; // a row with nothing but a height
  // Formulas: plain, results 0 / "" / false / error / string / date, shared and array formulas.
  ws.getCell('G2').value = { formula: 'B2*2', result: 0 } as ExcelJS.CellFormulaValue;
  ws.getCell('G3').value = { formula: 'CONCAT("")', result: '' } as ExcelJS.CellFormulaValue;
  ws.getCell('G4').value = { formula: 'B4>100', result: false } as ExcelJS.CellFormulaValue;
  ws.getCell('G5').value = { formula: '1/0', result: { error: '#DIV/0!' } } as ExcelJS.CellFormulaValue;
  ws.getCell('G6').value = { formula: 'A6&"x"', result: 'Item 4x' } as ExcelJS.CellFormulaValue;
  ws.getCell('G7').value = { formula: 'D7+1', result: 45000 } as ExcelJS.CellFormulaValue;
  ws.getCell('G7').numFmt = 'yyyy-mm-dd';
  ws.fillFormula('I2:I20', 'B2+C2', (row) => row * 2);
  (ws.fillFormula as (...args: unknown[]) => void)('J2:J4', 'SUM(B2:C2)', [1, 2, 3], 'array');
  ws.getCell('L1').value = { richText: [{ text: 'rich ' }, { font: { bold: true }, text: 'text' }] };
  ws.getCell('L2').value = { error: '#N/A' } as ExcelJS.CellErrorValue;
  ws.getCell('L3').value = 'line1\r\nline2';
  ws.getCell('L4').value = 'tab\there _x0041_';
  ws.mergeCells('A45:C46');
  ws.mergeCells('E45:E48');
  ws.getCell('B45').value = 'hidden by merge';

  const hidden = wb.addWorksheet('Hidden', { state: 'hidden' });
  hidden.addRow([1, 2, 3]);
  wb.addWorksheet('Empty');
  return new Uint8Array(await wb.xlsx.writeBuffer());
}

function sheetJsWorkbook(): Uint8Array {
  const rows: unknown[][] = [['id', 'name', 'amount', 'date']];
  for (let i = 0; i < 120; i++) {
    rows.push([i, `用户${i}`, i * 13.37, new Date(Date.UTC(2023, i % 12, 1))]);
  }
  const ws = XLSX.utils.aoa_to_sheet(rows, { cellDates: true });
  ws['!merges'] = [{ s: { r: 125, c: 0 }, e: { r: 126, c: 2 } }];
  ws['!cols'] = [{ wch: 12 }, { wpx: 90 }];
  ws.E2 = { t: 'n', v: 3, f: 'A2+B2' };
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Sheet One');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['only']]), 'Two');
  return new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }));
}

/** A hand-written package exercising the XML cases writers rarely produce. */
function handWritten(sheetXml: string, extra: { strings?: string; styles?: string; workbookPr?: string } = {}): Uint8Array {
  const files: Record<string, Uint8Array> = {
    '[Content_Types].xml': strToU8(
      '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>',
    ),
    '_rels/.rels': strToU8(
      '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    ),
    'xl/workbook.xml': strToU8(
      `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">${extra.workbookPr ?? ''}<sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    ),
    'xl/_rels/workbook.xml.rels': strToU8(
      `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>${extra.strings ? '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>' : ''}${extra.styles ? '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' : ''}</Relationships>`,
    ),
    'xl/worksheets/sheet1.xml': strToU8(
      `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">${sheetXml}</worksheet>`,
    ),
  };
  if (extra.strings) {
    files['xl/sharedStrings.xml'] = strToU8(`<?xml version="1.0" encoding="UTF-8"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${extra.strings}</sst>`);
  }
  if (extra.styles) {
    files['xl/styles.xml'] = strToU8(`<?xml version="1.0" encoding="UTF-8"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${extra.styles}</styleSheet>`);
  }
  return zipSync(files);
}

const STYLES =
  '<numFmts count="2"><numFmt numFmtId="164" formatCode="yyyy/mm/dd hh:mm"/><numFmt numFmtId="165" formatCode="&quot;€&quot; #,##0.0"/></numFmts>' +
  '<fonts count="3"><font><sz val="11"/><color theme="1"/><name val="Calibri"/></font><font><b val="0"/><i/><u val="double"/><sz val="10.5"/><color rgb="FF336699"/></font><font><u val="none"/><color auto="1"/></font></fonts>' +
  '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor indexed="13"/><bgColor indexed="64"/></patternFill></fill></fills>' +
  '<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border diagonalUp="1"><left style="hair"><color theme="3" tint="0.5"/></left><right><color rgb="FF00FF00"/></right><top style="mediumDashed"/><bottom style="slantDashDot"/><diagonal style="thin"/></border></borders>' +
  '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
  '<cellXfs count="6"><xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0"/><xf numFmtId="14" fontId="1" fillId="2" borderId="1" xfId="0" applyNumberFormat="1"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0"/><xf numFmtId="165" fontId="2" fillId="0" borderId="0"><alignment horizontal="right" vertical="center" wrapText="0" indent="2"/></xf><xf numFmtId="22" fontId="0" fillId="0" borderId="0"><alignment vertical="bottom" wrapText="true"/></xf><xf numFmtId="49" fontId="0" fillId="2" borderId="1"/></cellXfs>';

const STRINGS =
  '<si><t>plain</t></si><si><t xml:space="preserve"> padded _x000D_x </t></si><si><r><t>ri</t></r><r><rPr><b/></rPr><t>ch</t></r></si><si><t>phon</t><rPh sb="0" eb="1"><t>ignored</t></rPh><phoneticPr fontId="1"/></si><si/><si><t/></si>';

describe('streaming xlsx reader', () => {
  it('matches the ExcelJS path on generated workbooks', async () => {
    expect(await compare(await richWorkbook(false), 'exceljs')).toBe(true);
    expect(await compare(await richWorkbook(true), 'exceljs-1904')).toBe(true);
    expect(await compare(sheetJsWorkbook(), 'sheetjs')).toBe(true);
    expect(await compare(new Uint8Array(readFileSync(join(__dirname, '..', '..', 'samples', 'report.xlsx'))), 'report.xlsx')).toBe(true);
  });

  it('matches on hand-written XML edge cases', async () => {
    const sheet =
      '<sheetPr/><dimension ref="A1:H9"/><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" state="frozenSplit"/></sheetView><sheetView workbookViewId="1"><pane xSplit="5" state="frozen"/></sheetView></sheetViews>' +
      '<cols><col min="3" max="4" width="15.5" customWidth="1"/><col min="1" max="1" width="7"/><col min="6" max="6"/></cols>' +
      '<sheetData>' +
      '<row r="1" ht="20.25" customHeight="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s" s="1"><v>1</v></c><c r="C1" t="s"><v>2</v></c><c r="D1" t="s"><v>3</v></c><c r="E1" t="s"><v>4</v></c><c r="F1" t="s"><v>5</v></c></row>' +
      '<row r="2"><c r="A2" s="1"><v>45123.5</v></c><c r="B2" s="2"><v>45123.25</v></c><c r="C2" s="3"><v>-1234.56</v></c><c r="D2" s="0"><v>7</v></c><c r="E2" s="4"><v>0.5</v></c><c r="F2" s="5"/><c r="G2"/><c r="H2" s="0"/></row>' +
      '<row r="3"><c r="A3" t="str"><v>a &amp;lt; b</v></c><c r="B3" t="inlineStr"><is><t>inline &amp; text</t></is></c><c r="C3" t="b"><v>1</v></c><c r="D3" t="e"><v>#REF!</v></c><c r="E3"><v> 12 </v></c><c r="F3" t="n"><v>1E3</v></c></row>' +
      '<row r="4"><c r="A4"><f>SUM(A2:B2)</f><v>90246.75</v></c><c r="B4" s="1"><f>A2</f><v>45123.5</v></c><c r="C4" t="str"><f>A3</f><v>x&amp;amp;y</v></c><c r="D4" t="b"><f>TRUE()</f><v>0</v></c><c r="E4" t="e"><f>NA()</f><v>#N/A</v></c><c r="F4"><f>1</f></c></row>' +
      '<row r="5"><c r="A5"><f t="shared" ref="A5:C5" si="0">$A$2+B$2*A1</f><v>3</v></c><c r="B5"><f t="shared" si="0"/><v>4</v></c><c r="C5"><f t="shared" si="0"/><v>0</v></c></row>' +
      '<row r="7" ht="0"><c r="B7"><v>2</v></c></row>' +
      '<row r="7"><c r="C7"><v>3</v></c></row>' +
      '<row r="9"/>' +
      '</sheetData><mergeCells count="2"><mergeCell ref="D7:E8"/><mergeCell ref="G9"/></mergeCells>';
    expect(await compare(handWritten(sheet, { strings: STRINGS, styles: STYLES }), 'hand')).toBe(true);
    expect(await compare(handWritten(sheet, { strings: STRINGS, styles: STYLES, workbookPr: '<workbookPr date1904="1"/>' }), 'hand-1904')).toBe(true);
    // No styles part at all.
    expect(await compare(handWritten('<sheetData><row r="1"><c r="A1" s="3"><v>1</v></c></row></sheetData>'), 'no-styles')).toBe(true);
  });

  it('shows formula results of 0, FALSE and "" (both readers)', async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('S');
    ws.getCell('A1').value = { formula: '1-1', result: 0 } as ExcelJS.CellFormulaValue;
    ws.getCell('A2').value = { formula: '1>2', result: false } as ExcelJS.CellFormulaValue;
    ws.getCell('A3').value = { formula: 'CONCAT("")', result: '' } as ExcelJS.CellFormulaValue;
    ws.getCell('A4').value = { formula: '1+1', result: 2 } as ExcelJS.CellFormulaValue;
    ws.fillFormula('B1:B3', 'A1*0', [0, 0, 0]);
    const bytes = new Uint8Array(await wb.xlsx.writeBuffer());
    for (const fastReader of ['never', 'always'] as const) {
      const sheet = (await loadWorkbook(bytes, 'z.xlsx', { fastReader })).sheets[0];
      const rows = sheet.model.rows;
      expect(rows[0][0], fastReader).toEqual({ v: '0', n: true, raw: '=1-1' });
      expect(rows[1][0], fastReader).toEqual({ v: 'FALSE', raw: '=1>2' });
      expect(rows[2][0], fastReader).toEqual({ v: '', raw: '=CONCAT("")' });
      expect(rows[3][0], fastReader).toEqual({ v: '2', n: true, raw: '=1+1' });
      // Shared formulas too.
      expect(rows.slice(0, 3).map((r) => (r[1] as { v: string }).v), fastReader).toEqual(['0', '0', '0']);
      expect(sheet.scalars.get('0,0'), fastReader).toBe(0);
      expect(sheet.scalars.get('1,0'), fastReader).toBe(false);
      // An empty-string result has no cached value in the file (ExcelJS writes none).
    }
  });

  it('declines what it does not mirror, and the result is still the ExcelJS one', async () => {
    const cases = [
      '<sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData><hyperlinks><hyperlink ref="A1" location="S!A1"/></hyperlinks>',
      '<sheetData><row r="1"><c r="A1" t="inlineStr"><is><r><t>rich</t></r></is></c></row></sheetData>',
      '<sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData><mergeCells><mergeCell ref="A1:B2"/><mergeCell ref="B2:C3"/></mergeCells>',
      '<sheetData><row r="1"><c><v>1</v></c></row></sheetData>',
      '<sheetData><row r="1"><c r="A1"><f t="shared" si="3"/><v>1</v></c></row></sheetData>',
      '<x:sheetData><x:row r="1"><x:c r="A1"><x:v>1</x:v></x:c></x:row></x:sheetData>',
    ];
    for (const xml of cases) {
      const bytes = handWritten(xml);
      expect(readXlsxFast(bytes), xml).toBeUndefined();
      const a = await loadWorkbook(bytes, 'b.xlsx', { fastReader: 'never' });
      const b = await loadWorkbook(bytes, 'b.xlsx', { fastReader: 'always' });
      expect(b.sheets.map((s) => s.model)).toEqual(a.sheets.map((s) => s.model));
    }
  });
});
