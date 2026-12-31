// Diagram viewer: draw.io, Excalidraw, PlantUML, Graphviz and Mermaid files, drawn by the
// engines bundled with DocNext. Re-renders live while the source is edited beside it.
import '../shared/base.css';
import '../shared/overlays.css';
import './diagram.css';
import { DIAGRAM_LABELS, type DiagramKind } from '../../common/diagrams';
import { app, el, errorText, isDark, onMessage, onThemeChange, post, showStatus, t } from '../shared/api';
import { getAppearance, onAppearanceChange } from '../shared/appearance';
import { diagramElement, renderDiagram, type RenderedDiagram } from '../shared/diagrams';
import { savePng, saveSvg, standaloneSvg } from '../shared/diagrams/export';
import { exportBackground, handleDiagramKey, pageSelect } from '../shared/diagrams/lightbox';
import { overlayStack } from '../shared/overlayStack';
import { PanZoom } from '../shared/panZoom';
import { readState, writeState } from '../shared/sidebar';
import { customToolbar, iconButton, openExternalMenuItem, segmented } from '../shared/ui';

let kind: DiagramKind = 'drawio';
let source = '';
let fromImage = false;
let rendered: RenderedDiagram | undefined;
let page = Number(readState().diagramPage) || 0;
/** Guards against an older, slower render overwriting a newer one. */
let generation = 0;

const stage = el('div', { class: 'dg-stage' });
const sheet = el('div', { class: 'dg-sheet' });
const status = el('div', { class: 'dg-status' });
const errorBar = el('pre', { class: 'dg-error' });
errorBar.hidden = true;
const meta = el('span', { class: 'dv-label' });

const zoomLabel = el('button', { class: 'dv-btn dv-label dv-zoom-label', text: '100%', title: t('zoomActual') });
zoomLabel.type = 'button';
zoomLabel.addEventListener('click', () => panZoom.zoomTo(1));
const panZoom = new PanZoom(stage, {
  wheelPans: true,
  maxFit: 1.5,
  onChange: (scale) => (zoomLabel.textContent = `${Math.round(scale * 100)}%`),
});
const pager = pageSelect((next) => {
  page = next;
  writeState({ diagramPage: next });
  void render(false);
});
const zoomGroup = el('div', { class: 'dv-zoom' }, [
  iconButton('minus', t('zoomOut'), () => panZoom.zoomBy(1 / 1.25)),
  zoomLabel,
  iconButton('plus', t('zoomIn'), () => panZoom.zoomBy(1.25)),
  iconButton('expand', t('zoomFit'), () => panZoom.fit()),
]);

const view = segmented<'preview' | 'split' | 'source'>(
  t('view'),
  [
    ['preview', t('viewPreview')],
    ['split', t('viewSplit')],
    ['source', t('viewSource')],
  ],
  'preview',
  (mode) => {
    if (mode === 'preview') {
      post({ type: 'closeSource' });
    } else {
      post({ type: 'showSource', beside: mode === 'split' });
      if (mode === 'source') {
        view.set('preview');
      }
    }
  },
);

function save(format: 'svg' | 'png') {
  const svg = sheet.querySelector('svg');
  if (!svg || !rendered) {
    return;
  }
  const markup = standaloneSvg(svg, rendered.width, rendered.height, rendered.background);
  if (format === 'svg') {
    saveSvg(markup);
  } else {
    void savePng(markup, rendered.width, rendered.height, exportBackground(rendered, stage)).catch((err: unknown) =>
      showError(errorText(err)),
    );
  }
}

const toolbar = customToolbar({
  subtitle: () => DIAGRAM_LABELS[kind],
  slots: [
    { id: 'view', nodes: [view.node], visible: () => !fromImage },
    { id: 'pager', nodes: [pager.node] },
    { id: 'zoom', nodes: [zoomGroup] },
    { id: 'actions', nodes: [iconButton('export', t('mdExportPng'), () => save('png'))] },
  ],
  documentActions: [
    { id: 'diagramSvg', label: t('mdExportSvg'), icon: 'export', onClick: () => save('svg') },
    { id: 'diagramPng', slotId: 'actions', label: t('mdExportPng'), icon: 'export', onClick: () => save('png') },
    {
      id: 'diagramAsImage',
      label: t('diagramAsImage'),
      icon: 'crosshair',
      visible: () => fromImage,
      onClick: () => post({ type: 'imageView', as: 'image' }),
    },
    openExternalMenuItem(),
  ],
});

stage.append(status);
app.append(
  toolbar.node,
  errorBar,
  stage,
  el('div', { class: 'dv-statusbar' }, [el('div', { class: 'dv-spacer' }), meta]),
);
showStatus(status, t('loading'));

function showError(message: string) {
  errorBar.textContent = `${t('diagramError', DIAGRAM_LABELS[kind])}\n${message}`;
  errorBar.hidden = false;
}

async function render(keepView: boolean) {
  const run = ++generation;
  try {
    const result = await renderDiagram(kind, source, { dark: isDark(), page, baseUrl: document.baseURI });
    if (run !== generation) {
      return;
    }
    rendered = result;
    page = result.page;
    errorBar.hidden = true;
    status.hidden = true;
    sheet.style.background = result.background ?? '';
    sheet.replaceChildren(diagramElement(result));
    panZoom.setContent(sheet, result.width, result.height, keepView);
    pager.update(result.pages, result.page);
    meta.textContent = `${DIAGRAM_LABELS[kind]} · ${Math.round(result.width)} × ${Math.round(result.height)}`;
    toolbar.refresh();
    post({ type: 'status', ok: true, detail: `${kind}, ${result.pages.length} pages` });
  } catch (err) {
    if (run !== generation) {
      return;
    }
    // While typing, the last good drawing stays on screen under the error message.
    status.hidden = true;
    showError(errorText(err));
    post({ type: 'status', ok: false, detail: errorText(err) });
  }
}

onMessage((message) => {
  if (message.type === 'diagram') {
    const live = rendered !== undefined && kind === message.kind;
    kind = message.kind;
    source = message.source;
    fromImage = Boolean(message.fromImage);
    void render(live);
  } else if (message.type === 'diagramFiles') {
    void render(true);
  } else if (message.type === 'viewState') {
    view.set(message.split ? 'split' : 'preview');
  } else if (message.type === 'error') {
    status.hidden = false;
    showStatus(status, message.message, true);
    post({ type: 'status', ok: false, detail: message.message });
  }
});

let lastDark = isDark();
onThemeChange(() => {
  if (source && isDark() !== lastDark) {
    lastDark = isDark();
    void render(true);
  }
});

let lastEdges = getAppearance().diagramEdges;
onAppearanceChange((a) => {
  if (source && kind === 'mermaid' && a.diagramEdges !== lastEdges) {
    lastEdges = a.diagramEdges;
    void render(true);
  }
});

document.addEventListener('click', (e) => {
  const link = (e.target as Element | null)?.closest?.('a[href]');
  if (link) {
    e.preventDefault();
    post({ type: 'openLink', href: link.getAttribute('href')! });
  }
});

window.addEventListener('keydown', (e) => {
  const tag = (e.target as HTMLElement | null)?.tagName;
  if (e.altKey || overlayStack.hasOpen() || tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') {
    return;
  }
  if (handleDiagramKey(e, panZoom, pager)) {
    e.preventDefault();
  }
});

post({ type: 'ready' });
