// Diagrams inside the Markdown preview: fenced blocks (```drawio, ```plantuml, ```dot…) and
// image references to diagram files (`![](flow.drawio#page=2)`).
import { DIAGRAM_LABELS, diagramKindForFile, isDrawioImage, pageFromFragment, type DiagramKind } from '../../common/diagrams';
import { drawioFromImage } from '../../common/drawioEmbed';
import { el, errorText, isDark, t } from '../shared/api';
import { getAppearance } from '../shared/appearance';
import { diagramElement, renderDiagram } from '../shared/diagrams';
import { openDiagramLightbox, type DiagramView } from '../shared/diagrams/lightbox';
import { icons } from '../shared/icons';

/** Widest diagrams keep at least this share of their natural size and scroll instead. */
const MIN_INLINE_SCALE = 0.5;

const views = new WeakMap<HTMLElement, DiagramView>();

/** Replaces `<img>` references to local diagram files with diagram placeholders. */
export function adoptDiagramImages(root: HTMLElement): void {
  for (const img of root.querySelectorAll<HTMLImageElement>('img[src]')) {
    const src = img.getAttribute('src')!.trim();
    const path = src.split(/[?#]/)[0];
    const kind = diagramKindForFile(path) ?? (isDrawioImage(path) ? 'drawio' : undefined);
    if (!kind || /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(src)) {
      continue;
    }
    const alt = img.getAttribute('alt') ?? '';
    const box = el('span', { class: 'md-diagram md-diagram-loading', text: alt || t('loading') });
    box.dataset.kind = kind;
    box.dataset.file = src;
    box.dataset.alt = alt;
    const width = img.getAttribute('width');
    if (width && /^\d+(?:px|%)?$/.test(width)) {
      box.style.width = /\d$/.test(width) ? `${width}px` : width;
    }
    img.replaceWith(box);
  }
}

/**
 * morphdom hook: a drawn diagram is never replaced by its placeholder. If its source changed
 * it is marked for redrawing and the old drawing stays until the new one is ready.
 */
export function keepDrawnDiagram(from: HTMLElement, to: HTMLElement): boolean {
  if (
    !from.classList.contains('md-diagram') ||
    !to.classList.contains('md-diagram') ||
    !from.dataset.rendered ||
    from.dataset.kind !== to.dataset.kind ||
    (from.dataset.file === undefined) !== (to.dataset.file === undefined)
  ) {
    return false;
  }
  if (from.dataset.src !== to.dataset.src || from.dataset.file !== to.dataset.file) {
    delete from.dataset.rendered;
  }
  for (const name of ['data-line', 'data-line-end', 'data-src', 'data-file', 'data-alt']) {
    const value = to.getAttribute(name);
    if (value !== null) {
      from.setAttribute(name, value);
    }
  }
  return true;
}

/** Forces diagrams that come from files to be read and drawn again. */
export function staleDiagramFiles(article: HTMLElement): void {
  for (const node of article.querySelectorAll<HTMLElement>('.md-diagram')) {
    if (node.dataset.file !== undefined || /^\s*!include/m.test(node.dataset.src ?? '')) {
      delete node.dataset.rendered;
    }
  }
}

/** Source text of a placeholder; undefined when a draw.io image turns out to be a plain image. */
async function sourceOf(node: HTMLElement): Promise<{ source?: string; baseUrl: string }> {
  const file = node.dataset.file;
  if (file === undefined) {
    return { source: node.dataset.src ?? '', baseUrl: document.baseURI };
  }
  const url = new URL(file.split('#')[0], document.baseURI);
  const response = await fetch(url, { cache: 'no-store' }).catch(() => undefined);
  if (!response?.ok) {
    throw new Error(t('loadFailed', file));
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  const source = isDrawioImage(url.pathname) ? drawioFromImage(url.pathname, bytes) : new TextDecoder().decode(bytes);
  return { source, baseUrl: url.href };
}

async function draw(node: HTMLElement, dark: boolean): Promise<void> {
  const kind = node.dataset.kind as DiagramKind;
  const { source, baseUrl } = await sourceOf(node);
  if (source === undefined) {
    const img = el('img');
    img.src = node.dataset.file!;
    img.alt = node.dataset.alt ?? '';
    node.replaceChildren(img);
    node.classList.remove('md-diagram', 'md-diagram-loading', 'md-diagram-error');
    return;
  }
  const fragment = node.dataset.file?.split('#')[1] ?? '';
  let rendered = await renderDiagram(kind, source, { dark, baseUrl });
  const page = pageFromFragment(fragment, rendered.pages);
  if (page !== rendered.page) {
    rendered = await renderDiagram(kind, source, { dark, baseUrl, page });
  }
  const svg = diagramElement(rendered);
  svg.style.minWidth = `${Math.round(rendered.width * MIN_INLINE_SCALE)}px`;
  if (!svg.style.maxWidth) {
    svg.style.maxWidth = '100%';
  }
  if (node.dataset.alt) {
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', node.dataset.alt);
  }
  const firstDraw = !views.has(node);
  node.replaceChildren(svg);
  // A diagram wider than the page scrolls sideways; start from its middle, where the main
  // flow of a top-down chart usually is, not its left edge.
  if (firstDraw && node.scrollWidth > node.clientWidth + 1) {
    node.scrollLeft = (node.scrollWidth - node.clientWidth) / 2;
  }
  node.classList.remove('md-diagram-error', 'md-diagram-loading');
  node.classList.toggle('md-diagram-sheet', Boolean(rendered.background));
  node.classList.toggle('md-diagram-multi', rendered.pages.length > 1);
  node.style.background = rendered.background ?? '';
  views.set(node, { kind, source, baseUrl, rendered });
}

/** Draws every diagram that is new, changed, or drawn for the other colour scheme. */
export async function renderDiagrams(article: HTMLElement, onLayout: () => void): Promise<void> {
  const dark = isDark();
  // Mermaid takes its colours from the preview theme and its line style from the settings,
  // so it is redrawn when either changes too.
  const pageTheme = `${dark ? 'dark' : 'light'}|${document.body.dataset.theme ?? ''}|${getAppearance().diagramEdges ?? 'curved'}`;
  const schemeOf = (n: HTMLElement) => (n.dataset.kind === 'mermaid' ? pageTheme : dark ? 'dark' : 'light');
  const signature = (n: HTMLElement) => `${n.dataset.kind}|${n.dataset.src ?? ''}|${n.dataset.file ?? ''}`;
  const pending = [...article.querySelectorAll<HTMLElement>('.md-diagram')].filter(
    (n) => n.dataset.rendered !== schemeOf(n),
  );
  for (const node of pending) {
    const scheme = schemeOf(node);
    if (!node.isConnected || node.dataset.rendered === scheme) {
      continue;
    }
    const before = signature(node);
    try {
      await draw(node, dark);
    } catch (err) {
      views.delete(node);
      node.classList.remove('md-diagram-loading', 'md-diagram-sheet', 'md-diagram-multi');
      node.classList.add('md-diagram-error');
      node.style.background = '';
      const label = DIAGRAM_LABELS[node.dataset.kind as DiagramKind];
      node.replaceChildren(
        el('span', { class: 'md-diagram-error-title', text: t('diagramError', label) }),
        el('pre', { text: errorText(err) }),
      );
    }
    // Edited while it was being drawn: leave it unmarked so the next pass draws it again.
    if (signature(node) === before) {
      node.dataset.rendered = scheme;
    }
    decorateDiagrams(article);
    onLayout();
  }
}

/** Opens the fullscreen viewer for a drawn diagram; false if there is none. */
export function openDiagram(node: HTMLElement): boolean {
  const view = views.get(node);
  if (!view) {
    return false;
  }
  openDiagramLightbox(view);
  return true;
}

export function decorateDiagrams(article: HTMLElement): void {
  for (const node of article.querySelectorAll<HTMLElement>('.md-diagram')) {
    const view = views.get(node);
    if (!view || node.querySelector('.md-diagram-expand')) {
      continue;
    }
    const button = el('button', { class: 'md-diagram-expand', title: t('mdZoomDiagram') });
    button.type = 'button';
    const pages = view.rendered.pages.length;
    button.innerHTML = icons.expand;
    if (pages > 1) {
      button.classList.add('md-diagram-paged');
      button.append(el('span', { text: t('diagramPages', pages) }));
    }
    node.prepend(el('span', { class: 'md-diagram-tools' }, [button]));
  }
}
