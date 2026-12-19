// Fullscreen diagram viewer: opens fitted to the window, zooms around the pointer, drags to
// pan, switches pages, and exports SVG / PNG.
import type { DiagramKind } from '../../../common/diagrams';
import { el, errorText, isDark, t } from '../api';
import { overlayStack } from '../overlayStack';
import { PanZoom } from '../panZoom';
import { iconButton } from '../ui';
import { savePng, saveSvg, standaloneSvg } from './export';
import { diagramElement, renderDiagram, type RenderedDiagram } from './index';

export interface DiagramView {
  kind: DiagramKind;
  source: string;
  baseUrl?: string;
  rendered: RenderedDiagram;
}

const OVERLAY_ID = 'diagramLightbox';

let modal: HTMLElement | undefined;
let sheet: HTMLElement;
let panZoom: PanZoom;
let zoomBtn: HTMLButtonElement;
let pager: PageSelect;
let errorBox: HTMLElement;
let current: DiagramView | undefined;

export interface PageSelect {
  node: HTMLElement;
  update(pages: readonly string[], page: number): void;
  step(delta: -1 | 1): void;
}

/** Previous / page list / next, hidden for single-page diagrams. */
export function pageSelect(onSelect: (page: number) => void): PageSelect {
  const select = el('select', { class: 'dv-select dv-diagram-pages', title: t('page') });
  const go = (page: number) => {
    if (page >= 0 && page < select.options.length) {
      onSelect(page);
    }
  };
  select.addEventListener('change', () => go(select.selectedIndex));
  const prev = iconButton('left', t('prevPage'), () => go(select.selectedIndex - 1));
  const next = iconButton('right', t('nextPage'), () => go(select.selectedIndex + 1));
  const node = el('div', { class: 'dv-pager' }, [prev, select, next]);
  node.hidden = true;
  return {
    node,
    update(pages, page) {
      node.hidden = pages.length < 2;
      select.replaceChildren(
        ...pages.map((name, i) => {
          const option = el('option', { text: `${i + 1} / ${pages.length} · ${name || t('page')}` });
          option.value = String(i);
          return option;
        }),
      );
      select.selectedIndex = page;
      prev.disabled = page <= 0;
      next.disabled = page >= pages.length - 1;
    },
    step(delta) {
      go(select.selectedIndex + delta);
    },
  };
}

function show(view: DiagramView) {
  current = view;
  const { rendered } = view;
  errorBox.hidden = true;
  sheet.style.background = rendered.background ?? '';
  sheet.replaceChildren(diagramElement(rendered));
  panZoom.setContent(sheet, rendered.width + 32, rendered.height + 32);
  pager.update(rendered.pages, rendered.page);
}

async function goToPage(page: number) {
  const view = current;
  if (!view) {
    return;
  }
  try {
    const rendered = await renderDiagram(view.kind, view.source, { dark: isDark(), page, baseUrl: view.baseUrl });
    if (current === view) {
      show({ ...view, rendered });
    }
  } catch (err) {
    errorBox.textContent = errorText(err);
    errorBox.hidden = false;
  }
}

/** Colour behind exported PNGs: the drawing's own sheet, else the page it is shown on. */
export function exportBackground(rendered: RenderedDiagram, surface: Element): string {
  return rendered.background ?? (getComputedStyle(surface).backgroundColor || '#ffffff');
}

function exportCurrent(format: 'svg' | 'png') {
  const svg = sheet.querySelector('svg');
  if (!svg || !current) {
    return;
  }
  const { width, height, background } = current.rendered;
  const markup = standaloneSvg(svg, width, height, background);
  if (format === 'svg') {
    saveSvg(markup);
  } else {
    void savePng(markup, width, height, background ?? exportBackground(current.rendered, sheet)).catch((err: unknown) => {
      errorBox.textContent = errorText(err);
      errorBox.hidden = false;
    });
  }
}

function ensureModal(): HTMLElement {
  if (modal) {
    return modal;
  }
  sheet = el('div', { class: 'dv-lightbox-sheet' });
  errorBox = el('div', { class: 'dv-lightbox-error' });
  errorBox.hidden = true;
  const stage = el('div', { class: 'dv-lightbox-stage' });

  zoomBtn = el('button', { class: 'dv-btn dv-label', text: '100%', title: t('zoomActual') });
  zoomBtn.type = 'button';
  zoomBtn.addEventListener('click', () => panZoom.zoomTo(1));
  panZoom = new PanZoom(stage, {
    maxFit: 2,
    onChange: (scale) => (zoomBtn.textContent = `${Math.round(scale * 100)}%`),
  });
  pager = pageSelect((page) => void goToPage(page));

  const exportSvgBtn = el('button', { class: 'dv-btn', text: t('mdExportSvg') });
  exportSvgBtn.type = 'button';
  exportSvgBtn.addEventListener('click', () => exportCurrent('svg'));
  const exportPngBtn = el('button', { class: 'dv-btn dv-cm-primary', text: t('mdExportPng') });
  exportPngBtn.type = 'button';
  exportPngBtn.addEventListener('click', () => exportCurrent('png'));

  const bar = el('div', { class: 'dv-present-hud dv-lightbox-hud' }, [
    pager.node,
    iconButton('minus', t('zoomOut'), () => panZoom.zoomBy(1 / 1.25)),
    zoomBtn,
    iconButton('plus', t('zoomIn'), () => panZoom.zoomBy(1.25)),
    iconButton('expand', t('zoomFit'), () => panZoom.fit()),
    exportSvgBtn,
    exportPngBtn,
    iconButton('close', t('close'), () => closeDiagramLightbox()),
  ]);
  modal = el('div', { class: 'dv-lightbox' }, [stage, errorBox, bar]);
  modal.setAttribute('role', 'dialog');
  modal.setAttribute('aria-modal', 'true');
  modal.hidden = true;
  document.body.append(modal);

  window.addEventListener('keydown', (e) => {
    if (!modal || modal.hidden || e.altKey || (e.target as HTMLElement | null)?.tagName === 'SELECT') {
      return;
    }
    if (handleDiagramKey(e, panZoom, pager)) {
      e.preventDefault();
      e.stopPropagation();
    }
  }, true);
  return modal;
}

/** + / − zoom, 0 fits, 1 is 100 %, PageUp / PageDown change page. Returns true when handled. */
export function handleDiagramKey(e: KeyboardEvent, view: PanZoom, pages: PageSelect): boolean {
  switch (e.key) {
    case '+':
    case '=':
      view.zoomBy(1.25);
      return true;
    case '-':
    case '_':
      view.zoomBy(1 / 1.25);
      return true;
    case '0':
      view.fit();
      return true;
    case '1':
      view.zoomTo(1);
      return true;
    case 'PageUp':
      pages.step(-1);
      return true;
    case 'PageDown':
      pages.step(1);
      return true;
    default:
      return false;
  }
}

export function openDiagramLightbox(view: DiagramView): void {
  const m = ensureModal();
  // Shown first, so the stage has a size to fit the diagram into.
  m.hidden = false;
  show(view);
  overlayStack.push({
    id: OVERLAY_ID,
    isOpen: () => Boolean(modal && !modal.hidden),
    close: closeDiagramLightbox,
  });
}

export function closeDiagramLightbox(): void {
  if (modal && !modal.hidden) {
    modal.hidden = true;
    current = undefined;
    overlayStack.remove(OVERLAY_ID);
  }
}
