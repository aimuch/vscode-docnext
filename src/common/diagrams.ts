// Diagram formats DocNext renders itself (no other extension, no network): which source
// belongs to which engine, and how multi-diagram sources split into pages. Pure module.

export type DiagramKind = 'mermaid' | 'drawio' | 'plantuml' | 'graphviz' | 'excalidraw';

export const DIAGRAM_LABELS: Record<DiagramKind, string> = {
  mermaid: 'Mermaid',
  drawio: 'draw.io',
  plantuml: 'PlantUML',
  graphviz: 'Graphviz',
  excalidraw: 'Excalidraw',
};

const FENCE_KINDS: Record<string, DiagramKind> = {
  mermaid: 'mermaid',
  mmd: 'mermaid',
  drawio: 'drawio',
  dio: 'drawio',
  mxgraph: 'drawio',
  plantuml: 'plantuml',
  puml: 'plantuml',
  uml: 'plantuml',
  dot: 'graphviz',
  gv: 'graphviz',
  graphviz: 'graphviz',
  excalidraw: 'excalidraw',
};

const FILE_KINDS: Record<string, DiagramKind> = {
  drawio: 'drawio',
  dio: 'drawio',
  excalidraw: 'excalidraw',
  puml: 'plantuml',
  plantuml: 'plantuml',
  pu: 'plantuml',
  iuml: 'plantuml',
  wsd: 'plantuml',
  dot: 'graphviz',
  gv: 'graphviz',
  mmd: 'mermaid',
  mermaid: 'mermaid',
};

/** draw.io exports that carry their editable source: `name.drawio.svg`, `name.drawio.png`. */
const DRAWIO_IMAGE_RE = /\.(?:drawio|dio)\.(?:svg|png)$/i;

/** Engine for a fenced code block's language, if it is a diagram. */
export function diagramKindForFence(lang: string): DiagramKind | undefined {
  const key = lang.toLowerCase();
  return Object.hasOwn(FENCE_KINDS, key) ? FENCE_KINDS[key] : undefined;
}

export function isDrawioImage(path: string): boolean {
  return DRAWIO_IMAGE_RE.test(path);
}

/** Engine for a diagram source file (by extension). draw.io images are not source files. */
export function diagramKindForFile(path: string): DiagramKind | undefined {
  const ext = /\.([a-z0-9]+)$/i.exec(path)?.[1].toLowerCase() ?? '';
  return Object.hasOwn(FILE_KINDS, ext) ? FILE_KINDS[ext] : undefined;
}

/** Files that open in the diagram view with one click; the others stay text files by default. */
export function opensAsDiagram(path: string): boolean {
  return /\.(?:drawio|dio|excalidraw)$/i.test(path);
}

export interface PlantUmlBlock {
  name: string;
  source: string;
  /** Lines to subtract from an engine line number to get the line in the original text. */
  lineOffset: number;
}

/** Splits a PlantUML text into its `@start…`/`@end…` diagrams; a bare body is wrapped. */
export function splitPlantUml(text: string): PlantUmlBlock[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const blocks: PlantUmlBlock[] = [];
  let start = -1;
  for (let i = 0; i < lines.length; i++) {
    if (start < 0 && /^\s*@start\w+/.test(lines[i])) {
      start = i;
    } else if (start >= 0 && /^\s*@end\w+/.test(lines[i])) {
      blocks.push(plantUmlBlock(lines.slice(start, i + 1), start, blocks.length));
      start = -1;
    }
  }
  if (start >= 0) {
    const kind = /^\s*@start(\w+)/.exec(lines[start])![1];
    blocks.push(plantUmlBlock([...lines.slice(start), `@end${kind}`], start, blocks.length));
  }
  if (!blocks.length) {
    blocks.push({ name: '', source: ['@startuml', ...lines, '@enduml'].join('\n'), lineOffset: 1 });
  }
  return blocks;
}

function plantUmlBlock(lines: string[], start: number, index: number): PlantUmlBlock {
  const header = /^\s*@start\w+\s*(?:\(id=([^)]+)\)|(.*))$/.exec(lines[0]);
  const title = lines.map((l) => /^\s*title\s+(\S.*)$/.exec(l)?.[1]).find(Boolean);
  const name = (header?.[1] ?? header?.[2] ?? '').trim().replace(/^"|"$/g, '');
  return { name: name || title || String(index + 1), source: lines.join('\n'), lineOffset: -start };
}

/** Resolves a `#page=2`, `#2` or `#Page name` fragment to a page index (0-based). */
export function pageFromFragment(fragment: string, pages: readonly string[]): number {
  let value = fragment.replace(/^#/, '');
  try {
    value = decodeURIComponent(value);
  } catch {
    // Keep it as written.
  }
  if (!value) {
    return 0;
  }
  const byName = pages.indexOf(value);
  if (byName >= 0) {
    return byName;
  }
  const num = /^(?:page=)?(\d+)$/i.exec(value);
  return num ? Math.max(0, Math.min(pages.length - 1, Number(num[1]) - 1)) : 0;
}
