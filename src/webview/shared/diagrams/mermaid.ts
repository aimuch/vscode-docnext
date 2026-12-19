// Mermaid, loaded on first use (it is several MB).
import type { DiagramOptions, EngineResult } from './types';

type Mermaid = (typeof import('mermaid'))['default'];
let loader: Promise<Mermaid> | undefined;
let seq = 0;

export async function renderMermaid(source: string, opts: DiagramOptions): Promise<EngineResult> {
  loader ??= import('mermaid').then((m) => m.default);
  const mermaid = await loader;
  mermaid.initialize({ startOnLoad: false, theme: opts.dark ? 'dark' : 'default', securityLevel: 'strict' });
  const id = `dv-mermaid-${++seq}`;
  try {
    return { svg: (await mermaid.render(id, source)).svg };
  } finally {
    // Mermaid leaves its temporary measuring nodes in <body> when rendering throws.
    document.getElementById(id)?.remove();
    document.getElementById(`d${id}`)?.remove();
  }
}
