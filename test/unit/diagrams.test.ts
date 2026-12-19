import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  diagramKindForFence,
  diagramKindForFile,
  isDrawioImage,
  opensAsDiagram,
  pageFromFragment,
  splitPlantUml,
} from '../../src/common/diagrams';
import { drawioFromImage, drawioFromPng, drawioFromSvg } from '../../src/common/drawioEmbed';
import { sanitizeExportHtml } from '../../src/host/markdown/exportPage';
import { MarkdownRenderer } from '../../src/host/markdown/renderer';

const root = join(__dirname, '..', '..');
const sample = (name: string) => new Uint8Array(readFileSync(join(root, 'samples/diagrams', name)));
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

describe('diagram formats', () => {
  it('recognises fence languages, whatever their case', () => {
    expect(diagramKindForFence('DrawIO')).toBe('drawio');
    expect(diagramKindForFence('puml')).toBe('plantuml');
    expect(diagramKindForFence('uml')).toBe('plantuml');
    expect(diagramKindForFence('dot')).toBe('graphviz');
    expect(diagramKindForFence('excalidraw')).toBe('excalidraw');
    for (const other of ['', 'ts', 'xml', 'constructor', '__proto__']) {
      expect(diagramKindForFence(other), other).toBeUndefined();
    }
  });

  it('recognises files, and tells draw.io images from diagram sources', () => {
    expect(diagramKindForFile('/a/b.drawio')).toBe('drawio');
    expect(diagramKindForFile('C4.PUML')).toBe('plantuml');
    expect(diagramKindForFile('x.drawio.svg')).toBeUndefined();
    expect(diagramKindForFile('dot')).toBeUndefined();
    expect(isDrawioImage('x.drawio.svg')).toBe(true);
    expect(isDrawioImage('x.dio.PNG')).toBe(true);
    expect(isDrawioImage('x.svg')).toBe(false);
  });

  it('has an editor contribution matching every supported file', () => {
    const patterns = (viewType: string): string[] =>
      pkg.contributes.customEditors
        .find((e: { viewType: string }) => e.viewType === viewType)
        .selector.map((s: { filenamePattern: string }) => s.filenamePattern.slice(1));
    for (const ext of [...patterns('docnext.diagram'), ...patterns('docnext.diagramText')]) {
      expect(diagramKindForFile(`x${ext}`), ext).toBeDefined();
    }
    expect(patterns('docnext.diagram').every((ext) => opensAsDiagram(`x${ext}`))).toBe(true);
    expect(patterns('docnext.diagramText').some((ext) => opensAsDiagram(`x${ext}`))).toBe(false);
  });

  it('resolves page fragments by number and by name', () => {
    const pages = ['登录流程', 'UML', '2024'];
    expect(pageFromFragment('', pages)).toBe(0);
    expect(pageFromFragment('page=2', pages)).toBe(1);
    expect(pageFromFragment('3', pages)).toBe(2);
    expect(pageFromFragment('2024', pages)).toBe(2);
    expect(pageFromFragment('UML', pages)).toBe(1);
    expect(pageFromFragment(encodeURIComponent('登录流程'), pages)).toBe(0);
    expect(pageFromFragment('page=99', pages)).toBe(2);
    expect(pageFromFragment('%E0%A4%A', pages)).toBe(0);
  });
});

describe('PlantUML sources', () => {
  it('wraps a bare body and keeps line numbers', () => {
    expect(splitPlantUml('A -> B')).toEqual([{ name: '', source: '@startuml\nA -> B\n@enduml', lineOffset: 1 }]);
  });

  it('splits several diagrams and names them', () => {
    const blocks = splitPlantUml('intro\n@startuml First\nA->B\n@enduml\n\n@startmindmap\ntitle Map\n* x\n@endmindmap\n@startuml\nC->D');
    expect(blocks.map((b) => b.name)).toEqual(['First', 'Map', '3']);
    expect(blocks[1].source).toBe('@startmindmap\ntitle Map\n* x\n@endmindmap');
    // Engine line 2 of the second block is line 7 of the file.
    expect(2 - blocks[1].lineOffset).toBe(7);
    expect(blocks[2].source.endsWith('C->D\n@enduml')).toBe(true);
  });
});

describe('draw.io exports', () => {
  const xml = new TextDecoder().decode(sample('architecture.drawio'));

  it('reads the diagram embedded in SVG and PNG files', () => {
    expect(drawioFromImage('a.drawio.svg', sample('exported.drawio.svg'))).toBe(xml);
    expect(drawioFromImage('a.drawio.png', sample('exported.drawio.png'))).toBe(xml);
  });

  it('returns nothing for ordinary or damaged images', () => {
    expect(drawioFromSvg('<svg width="1"><g content="&lt;mxfile/&gt;"/></svg>')).toBeUndefined();
    expect(drawioFromSvg('<svg content="hello"/>')).toBeUndefined();
    expect(drawioFromPng(new Uint8Array([1, 2, 3]))).toBeUndefined();
    expect(drawioFromPng(sample('exported.drawio.png').slice(0, 200))).toBeUndefined();
  });
});

describe('diagrams in Markdown', () => {
  const renderer = new MarkdownRenderer();

  it('emits a placeholder that carries the kind and the escaped source', () => {
    const { html } = renderer.render('```drawio\n<mxGraphModel a="1"/>\n```\n');
    expect(html).toContain('<div class="md-diagram" data-kind="drawio" data-line="0" data-line-end="3"');
    expect(html).toContain('data-src="&lt;mxGraphModel a=&quot;1&quot;/&gt;\n"');
    expect(renderer.render('```xml\n<a/>\n```').html).not.toContain('md-diagram');
  });

  it('keeps pictures inside diagrams when exporting, but no scripts', () => {
    const out = sanitizeExportHtml(
      '<svg><image xlink:href="data:image/svg+xml;base64,AA"></image><a href="data:text/html,x">l</a><g onclick="x()"></g></svg>',
      { allowSvgImageData: true },
    );
    expect(out).toContain('data:image/svg+xml;base64,AA');
    expect(out).not.toContain('text/html');
    expect(out).not.toContain('onclick');
  });
});

describe('bundled draw.io viewer', () => {
  it('is the unmodified upstream release', () => {
    const sha = (name: string) => createHash('sha256').update(readFileSync(join(root, 'vendor/drawio', name))).digest('hex');
    expect(sha('viewer-static.min.js')).toBe('9c0a40c6703c6b9f96b90e919cd50d58276cb21747e86dc9c46658ffa2ee8b23');
    expect(sha('stencils.min.js')).toBe('d36f8cd1c7e59f884446fa1d9f65b684b705b926e96210d4555b628c03c6b376');
  });
});
