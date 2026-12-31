import 'katex/dist/katex.min.css';
import type { HostMessage, TocEntry } from '../../common/protocol';
import { countDocumentWords } from '../../common/textStats';
import '../shared/base.css';
import '../shared/overlays.css';
import './markdown.css';
import { createAiAssistant } from '../shared/aiAssistant';
import { app, el, errorText, isDark, onMessage, onThemeChange, post, t } from '../shared/api';
import { getAppearance, highlightToggle, onAppearanceChange, updateAppearance } from '../shared/appearance';
import { getFileState } from '../shared/fileState';
import { icons } from '../shared/icons';
import { bindLiveViewerStatus, overlayStack } from '../shared/overlayStack';
import { attachSelectionRenderPopover, copyRenderedContent } from '../shared/selectionRenderPopover';
import { Outline, readState, Sidebar, writeState } from '../shared/sidebar';
import { createFindWidget } from '../shared/find';
import { customToolbar, iconButton, moreMenu, segmented, toggleButton } from '../shared/ui';
import { createZoom } from '../shared/zoom';
import { PreviewFind } from './find';
import { SegmentView } from './segments';
import { adoptDiagramImages, decorateDiagrams, keepDrawnDiagram, openDiagram, renderDiagrams, staleDiagramFiles } from './diagrams';
import { MarkdownSlideDeck } from './slides';
import { attachTableHighlight } from './tableHighlight';
import {
  attachLinkPreviews,
  createBackToTop,
  createBreadcrumb,
  decorateCodeBlocks,
  decorateHeadings,
  headingPath,
  stripChrome,
} from './enhance';

const scroller = el('div', { class: 'md-scroll' });
const article = el('article', { class: 'markdown-body' });
scroller.append(article);

const sidebar = new Sidebar(t('toc'), undefined, { defaultOpen: true });
let latestToc: TocEntry[] = [];
const outline = new Outline((id) => scrollToAnchor(`#${id}`), {
  onReorder: (fromKey, toKey, pos) => {
    const fromIdx = latestToc.findIndex((h) => h.id === fromKey);
    const toIdx = latestToc.findIndex((h) => h.id === toKey);
    if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) return;
    const fromItem = latestToc[fromIdx];
    const toItem = latestToc[toIdx];
    const lines = getSourceLines();
    const sectionEnd = (idx: number): number => {
      const lvl = latestToc[idx].level;
      for (let i = idx + 1; i < latestToc.length; i++) {
        if (latestToc[i].level <= lvl) {
          return latestToc[i].line;
        }
      }
      return lines.length;
    };
    const fromEnd = sectionEnd(fromIdx);
    const toLine = pos === 'after' ? sectionEnd(toIdx) : toItem.line;
    post({
      type: 'moveMarkdownLines',
      fromStart: fromItem.line,
      fromEnd,
      toLine,
    });
  },
});
sidebar.panel().append(outline.node);

// Preview: this tab only. Split: the text editor beside it. Source: the text editor instead.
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

const zoom = createZoom((value) => article.style.setProperty('zoom', String(value)), scroller);

const tableHighlight = attachTableHighlight(article, () => getAppearance().highlight);
onAppearanceChange((a) => {
  if (!a.highlight) {
    tableHighlight.clear();
  }
});

// ---------------------------------------------------------------- find

const find = new PreviewFind(article, scroller);
const findWidget = createFindWidget(find, scroller);

// ---------------------------------------------------------------- edit mode

/** Full Markdown source of the last render, split lazily only when editing a block in place. */
let rawSource = '';
let cachedSourceLines: string[] | undefined;
let editing: { block: HTMLElement; box: HTMLElement; commit: () => number } | undefined;
/** Updates that arrived while a block was being edited; applied once editing ends. */
let deferredPatches: PatchMessage[] = [];
const modEnterHint = /Mac|iPhone|iPad/i.test(navigator.platform) ? '⌘↵' : 'Ctrl+↵';

function getSourceLines(): string[] {
  return (cachedSourceLines ??= rawSource.split(/\r?\n/));
}

const editToggle = toggleButton('pencil', t('editMode'), (on) => setEditMode(on));

function setEditMode(on: boolean) {
  scroller.classList.toggle('md-editing', on);
  editToggle.set(on);
  writeState({ mdEdit: on });
  if (!on) {
    closeEditor();
  }
}

/** The top-level block (a direct child of the article) that carries source line numbers. */
function blockAt(target: Element | null): HTMLElement | undefined {
  let node = target;
  while (node && node.parentElement !== article) {
    node = node.parentElement;
  }
  return node instanceof HTMLElement && node.dataset.lineEnd !== undefined ? node : undefined;
}

function closeEditor() {
  if (!editing) {
    return;
  }
  editing.box.remove();
  editing.block.hidden = false;
  editing = undefined;
  const queued = deferredPatches;
  deferredPatches = [];
  queued.forEach(applyPatch);
}

let escapedDecoded = false;

function openEditor(block: HTMLElement) {
  if (escapedDecoded) {
    return;
  }
  closeEditor();
  const lines = getSourceLines();
  const start = Number(block.dataset.line);
  const end = Math.min(Number(block.dataset.lineEnd), lines.length);
  if (!Number.isFinite(start) || end <= start) {
    return;
  }
  const original = lines.slice(start, end).join('\n');
  // Blocks end with blank separator lines; edit the text, keep the separation.
  const text = original.replace(/\n+$/, '');
  const lastLine = start + text.split('\n').length;
  const label = lastLine === start + 1 ? t('editLine', start + 1) : t('editLines', start + 1, lastLine);
  const textarea = el('textarea', { class: 'md-edit-text' });
  textarea.value = text;
  textarea.spellcheck = false;
  textarea.setAttribute('aria-label', label);
  const save = el('button', { class: 'dv-btn md-edit-save', text: `${t('save')} ${modEnterHint}` });
  save.type = 'button';
  const cancel = el('button', { class: 'dv-btn', text: `${t('cancel')} Esc` });
  cancel.type = 'button';
  const box = el('div', { class: 'md-edit' }, [
    el('div', { class: 'md-edit-head' }, [
      el('span', { text: label }),
      el('span', { class: 'md-edit-actions' }, [cancel, save]),
    ]),
    textarea,
  ]);
  const commit = (): number => {
    const value = textarea.value;
    let nextLineCount = original.split('\n').length;
    if (value !== text) {
      const trailing = original.slice(text.length);
      const nextText = value === '' ? '' : value + trailing;
      nextLineCount = nextText === '' ? 0 : nextText.split('\n').length;
      post({ type: 'editBlock', start, end: start + original.split('\n').length, text: nextText, expected: original });
    }
    closeEditor();
    return Math.max(0, start + nextLineCount - 1);
  };
  save.addEventListener('click', () => commit());
  cancel.addEventListener('click', closeEditor);
  textarea.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      closeEditor();
    } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      commit();
    }
    e.stopPropagation();
  });
  const fit = () => {
    textarea.style.height = 'auto';
    textarea.style.height = `${Math.min(textarea.scrollHeight + 2, 480)}px`;
  };
  textarea.addEventListener('input', fit);
  block.after(box);
  block.hidden = true;
  editing = { block, box, commit };
  fit();
  textarea.focus();
}

article.addEventListener('dblclick', (event) => {
  if (!scroller.classList.contains('md-editing')) {
    return;
  }
  const block = blockAt(event.target as Element);
  if (block && !block.closest('.md-edit')) {
    event.preventDefault();
    window.getSelection()?.removeAllRanges();
    openEditor(block);
  }
});

// ---------------------------------------------------------------- right-to-left

let rtl = readState().rtl === true;
const rtlToggle = toggleButton('rtl', t('rtl'), (on) => setRtl(on));

function setRtl(on: boolean) {
  rtl = on;
  rtlToggle.set(on);
  writeState({ rtl });
  article.dir = on ? 'rtl' : '';
}

// ---------------------------------------------------------------- export

function exportAs(format: 'html' | 'pdf') {
  segments.settleAll();
  const copy = article.cloneNode(true) as HTMLElement;
  copy.querySelectorAll('.md-copy, .md-edit, .md-diagram-expand').forEach((n) => n.remove());
  stripChrome(copy);
  copy.querySelectorAll<HTMLInputElement>('li.task-list-item input[type="checkbox"]').forEach((c) => {
    c.disabled = true;
  });
  copy.querySelectorAll<HTMLElement>('[hidden]').forEach((n) => (n.hidden = false));
  copy.querySelectorAll('.md-hl-row, .md-hl-col, .md-hl-cell').forEach((n) =>
    n.classList.remove('md-hl-row', 'md-hl-col', 'md-hl-cell'),
  );
  post({ type: 'export', format, html: copy.innerHTML, theme: getAppearance().theme, dark: isDark(), rtl });
}

const exportDropdown = moreMenu(
  t('exportMenu'),
  [
    { label: t('exportHtml'), onClick: () => exportAs('html') },
    { label: t('exportPdf'), hint: t('exportPdfHint'), onClick: () => exportAs('pdf') },
  ],
  'export',
  { compact: true },
);

const slideDeck = new MarkdownSlideDeck(article, () => scroller);
const slideModeBtn = iconButton('play', `${t('mdSlideMode')} (F5)`, () => slideDeck.open());
const historyBtn = iconButton('history', t('slotHistory'), () => post({ type: 'history' }));

interface MdSelectionMeta {
  startLine?: number;
  endLine?: number;
  selectedPhrase?: string;
}

function captureMdAiContext() {
  const lines = getSourceLines();
  if (editing) {
    const start = Number(editing.block.dataset.line);
    const end = Math.min(Number(editing.block.dataset.lineEnd), lines.length);
    const ta = editing.box.querySelector<HTMLTextAreaElement>('textarea');
    const val = ta?.value ?? '';
    return {
      selection: val,
      surrounding: rawSource.slice(0, 8000),
      badge: t('editLines', start + 1, Math.max(start + 1, end)),
      meta: { startLine: start, endLine: end } satisfies MdSelectionMeta,
    };
  }

  const sel = window.getSelection();
  if (sel && !sel.isCollapsed && sel.rangeCount > 0) {
    const range = sel.getRangeAt(0);
    const startEl =
      range.startContainer.nodeType === Node.ELEMENT_NODE
        ? (range.startContainer as Element)
        : range.startContainer.parentElement;
    const endEl =
      range.endContainer.nodeType === Node.ELEMENT_NODE
        ? (range.endContainer as Element)
        : range.endContainer.parentElement;
    if (startEl && endEl && article.contains(startEl) && article.contains(endEl)) {
      const b0 = blockAt(startEl);
      const b1 = blockAt(endEl);
      const startLine = b0 ? Number(b0.dataset.line) : undefined;
      const endLine = b1 ? Math.min(Number(b1.dataset.lineEnd), lines.length) : undefined;
      const selStr = sel.toString().trim();
      const rawBlock =
        startLine !== undefined && endLine !== undefined && endLine > startLine
          ? lines.slice(startLine, endLine).join('\n').replace(/\n+$/, '')
          : selStr;
      // If the user selected a unique phrase strictly shorter than the block, target that exact phrase!
      const isUniquePhrase =
        selStr.length >= 2 &&
        rawBlock.length > selStr.length + 4 &&
        rawBlock.indexOf(selStr) >= 0 &&
        rawBlock.indexOf(selStr) === rawBlock.lastIndexOf(selStr);
      return {
        selection: isUniquePhrase ? selStr : rawBlock || selStr,
        surrounding: rawSource.slice(0, 8000),
        badge:
          startLine !== undefined && endLine !== undefined
            ? isUniquePhrase
              ? `L${startLine + 1} (${selStr.length})`
              : `L${startLine + 1}–${endLine}`
            : t('aiContextSelection', selStr.length),
        meta: {
          startLine,
          endLine,
          selectedPhrase: isUniquePhrase ? selStr : undefined,
        } satisfies MdSelectionMeta,
      };
    }
  }

  return {
    surrounding: rawSource,
    badge: t('aiContextDocument'),
    meta: {} satisfies MdSelectionMeta,
  };
}

let openDrawerFn: (() => void) | undefined;

const ai = createAiAssistant({
  viewerKind: 'markdown',
  captureContext: captureMdAiContext,
  selectionRoot: article,
  onOpenSettings: () => openDrawerFn?.(),
  focusReturnTarget: () => scroller,
  applyActions: [
    {
      id: 'replace',
      label: () => t('aiApplyReplace'),
      primary: true,
      visible: ({ captured }) => {
        const m = captured.meta as MdSelectionMeta | undefined;
        return m?.startLine !== undefined && m?.endLine !== undefined && m.endLine > m.startLine;
      },
      onApply: ({ text, captured }) => {
        const m = captured.meta as MdSelectionMeta;
        const lines = getSourceLines();
        const start = m.startLine!;
        const end = Math.min(m.endLine!, lines.length);
        const expected = lines.slice(start, end).join('\n');
        const stripped = expected.replace(/\n+$/, '');
        const trailing = expected.slice(stripped.length) || '\n';
        let nextBlock: string;
        if (m.selectedPhrase && stripped.includes(m.selectedPhrase)) {
          nextBlock = stripped.replace(m.selectedPhrase, () => text.trim()) + trailing;
        } else {
          nextBlock = text.trimEnd() + trailing;
        }
        closeEditor();
        post({ type: 'editBlock', start, end, text: nextBlock, expected });
      },
    },
    {
      id: 'insert',
      label: () => t('aiApplyInsert'),
      primary: false,
      onApply: ({ text, captured }) => {
        const m = captured.meta as MdSelectionMeta | undefined;
        const lines = getSourceLines();
        const at =
          m?.endLine !== undefined && m.endLine <= lines.length ? m.endLine : lines.length;
        const prefix = at > 0 && (lines[at - 1] ?? '').trim() !== '' ? '\n' : '';
        closeEditor();
        post({
          type: 'editBlock',
          start: at,
          end: at,
          text: `${prefix}${text.trimEnd()}\n\n`,
          expected: '',
        });
      },
    },
  ],
});

let focusMode = false;
const focusExitPill = el('button', { class: 'md-focus-exit', text: t('mdExitFocus') });
focusExitPill.type = 'button';
focusExitPill.hidden = true;
const focusToggle = toggleButton('focus', t('mdFocusMode'), (on) => setFocusMode(on));
function setFocusMode(on: boolean) {
  focusMode = on;
  document.body.classList.toggle('md-focus-mode', on);
  focusToggle.set(on);
  focusExitPill.hidden = !on;
  if (on) {
    overlayStack.push({
      id: 'mdFocusMode',
      isOpen: () => focusMode,
      close: () => setFocusMode(false),
    });
  } else {
    overlayStack.remove('mdFocusMode');
  }
}
focusExitPill.addEventListener('click', () => setFocusMode(false));

const progressBar = el('div', { class: 'md-reading-progress' });
const progressFill = el('div', { class: 'md-reading-progress-fill' });
progressBar.append(progressFill);

const escapedCopyRichBtn = el('button', { class: 'dv-btn dv-btn-primary', text: t('copyRendered') });
escapedCopyRichBtn.type = 'button';
const escapedCopyPlainBtn = el('button', { class: 'dv-btn', text: t('copyUnescaped') });
escapedCopyPlainBtn.type = 'button';
const flashCopyBtn = (btn: HTMLButtonElement, label: string) => {
  btn.textContent = t('copied');
  setTimeout(() => {
    btn.textContent = label;
  }, 1500);
};
escapedCopyRichBtn.addEventListener('click', () => {
  void copyRenderedContent(article.innerHTML, rawSource.trim()).then((ok) => {
    if (ok) flashCopyBtn(escapedCopyRichBtn, t('copyRendered'));
  });
});
escapedCopyPlainBtn.addEventListener('click', () => {
  void navigator.clipboard?.writeText(rawSource.trim()).then(() => {
    flashCopyBtn(escapedCopyPlainBtn, t('copyUnescaped'));
  });
});
const escapedBanner = el('div', { class: 'dv-escaped-banner' }, [
  el('span', { text: t('escapedNotice') }),
  el('div', { class: 'dv-spacer' }),
  escapedCopyRichBtn,
  escapedCopyPlainBtn,
]);
escapedBanner.hidden = true;

const topBar = customToolbar({
  subtitle: 'Markdown',
  slots: [
    { id: 'nav', nodes: [sidebar.toggle] },
    { id: 'view', nodes: [view.node] },
    { id: 'zoom', nodes: zoom.nodes },
    { id: 'find', nodes: findWidget.nodes },
    { id: 'edit', label: t('editMode'), nodes: [editToggle.node] },
    { id: 'highlight', nodes: [highlightToggle()] },
    { id: 'ai', nodes: [ai.button] },
    { id: 'actions', label: t('exportMenu'), nodes: [exportDropdown] },
    { id: 'history', nodes: [historyBtn], visible: () => getFileState().history },
    { id: 'rtl', nodes: [rtlToggle.node] },
  ],
  documentActions: [
    { id: 'ai', slotId: 'ai', label: t('aiAssistant'), icon: 'sparkle', onClick: () => ai.open() },
    { id: 'slideMode', label: t('mdSlideMode'), icon: 'play', toolbarNode: slideModeBtn, onClick: () => slideDeck.open() },
    { id: 'focusMode', label: t('mdFocusMode'), icon: 'focus', toolbarNode: focusToggle.node, onClick: () => setFocusMode(!focusMode) },
    {
      id: 'copyRendered',
      label: t('copyRendered'),
      icon: 'export',
      onClick: () => void copyRenderedContent(article.innerHTML, rawSource.trim()),
    },
    { id: 'exportHtml', label: t('exportHtml'), icon: 'export', onClick: () => exportAs('html') },
    { id: 'exportPdf', label: t('exportPdf'), hint: t('exportPdfHint'), icon: 'export', onClick: () => exportAs('pdf') },
    { id: 'history', slotId: 'history', label: t('history'), icon: 'history', visible: () => getFileState().history, onClick: () => post({ type: 'history' }) },
  ],
  documentOptions: [
    {
      label: () => t('setDefault', getFileState().ext || 'md'),
      visible: () => getFileState().isDefault !== undefined,
      checked: () => getFileState().isDefault === true,
      onChange: (on) => post({ type: 'setDefault', on }),
    },
    {
      label: t('editMode'),
      checked: () => scroller.classList.contains('md-editing'),
      onChange: (on) => setEditMode(on),
    },
    {
      label: t('highlightRowCol'),
      checked: () => getAppearance().highlight,
      onChange: (on) => updateAppearance({ highlight: on }),
    },
    {
      label: t('rtl'),
      checked: () => rtl,
      onChange: (on) => setRtl(on),
    },
  ],
});

const statusLabel = el('span', { class: 'dv-label' });
let mdInitialRendered = false;
bindLiveViewerStatus(
  (mode, overlays) => post({ type: 'status', ok: true, mode, overlays }),
  () => (scroller.classList.contains('md-editing') ? 'edit' : 'read'),
  () => mdInitialRendered,
);
openDrawerFn = () => topBar.openDrawer();
const breadcrumb = createBreadcrumb((id) => scrollToAnchor(`#${id}`));
const backToTop = createBackToTop(scroller);
const mdStatusBar = el('div', { class: 'dv-statusbar' }, [breadcrumb.node, el('div', { class: 'dv-spacer' }), statusLabel]);

scroller.tabIndex = -1;
app.append(
  topBar.node,
  escapedBanner,
  progressBar,
  el('div', { class: 'dv-body' }, [sidebar.node, el('div', { class: 'dv-main' }, [sidebar.expandBtn, scroller, backToTop])]),
  mdStatusBar,
  focusExitPill,
);
attachSelectionRenderPopover(article);
attachLinkPreviews(article);
setEditMode(readState().mdEdit === true);
setRtl(rtl);

progressBar.setAttribute('role', 'progressbar');
progressBar.setAttribute('aria-valuemin', '0');
progressBar.setAttribute('aria-valuemax', '100');

function updateReadingProgress() {
  const maxScroll = scroller.scrollHeight - scroller.clientHeight;
  const scrollable = maxScroll > 20;
  progressBar.hidden = !scrollable;
  const pct = scrollable ? Math.min(100, Math.max(0, (scroller.scrollTop / maxScroll) * 100)) : 0;
  progressFill.style.width = `${pct.toFixed(1)}%`;
  progressBar.setAttribute('aria-valuenow', String(Math.round(pct)));
}

let progressRaf = 0;
scroller.addEventListener(
  'scroll',
  () => {
    if (!progressRaf) {
      progressRaf = requestAnimationFrame(() => {
        progressRaf = 0;
        updateReadingProgress();
      });
    }
  },
  { passive: true },
);
if (typeof ResizeObserver !== 'undefined') {
  new ResizeObserver(() => updateReadingProgress()).observe(article);
}

// Use Alt+Z for Focus Mode so we never hijack VS Code's global Ctrl/Cmd+Shift+F search!
window.addEventListener('keydown', (e) => {
  const tag = (e.target as HTMLElement | null)?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
  if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.key.toLowerCase() === 'z') {
    e.preventDefault();
    setFocusMode(!focusMode);
  }
});

// Clipboard Image Paste in Edit Mode -> saves to `assets/paste-*.png` and inserts `![](assets/...)`.
window.addEventListener('paste', (e) => {
  if (!scroller.classList.contains('md-editing') || !e.clipboardData) {
    return;
  }
  const imgItem = Array.from(e.clipboardData.items).find((it) => it.type.startsWith('image/'));
  const file = imgItem?.getAsFile();
  if (!file) {
    return;
  }
  e.preventDefault();
  const ext = file.type.includes('jpeg') ? 'jpg' : file.type.includes('webp') ? 'webp' : file.type.includes('gif') ? 'gif' : 'png';
  let insertAtLine: number | undefined;
  if (editing) {
    insertAtLine = editing.commit();
  }
  void file.arrayBuffer().then((buf) => {
    post({ type: 'pasteImage', bytes: new Uint8Array(buf), ext, insertAtLine });
  });
});

// Floating "Inspect in DocNext Image" pill on hovered local images + diagram click-to-zoom
let hoveredImgSrc = '';
const inspectImgBtn = el('button', { class: 'md-img-inspect-pill', title: t('mdInspectImage') });
inspectImgBtn.type = 'button';
inspectImgBtn.innerHTML = `${icons.search}<span>${t('mdInspectImageShort')}</span>`;
inspectImgBtn.hidden = true;
inspectImgBtn.addEventListener('click', (e) => {
  e.preventDefault();
  e.stopPropagation();
  if (hoveredImgSrc) {
    post({ type: 'inspectImage', src: hoveredImgSrc });
  }
});
document.body.append(inspectImgBtn);

scroller.addEventListener('mousemove', (e) => {
  const target = e.target as HTMLElement | null;
  if (target === inspectImgBtn) {
    return;
  }
  const img = target instanceof HTMLImageElement && article.contains(target) ? target : undefined;
  const rawSrc = img?.getAttribute('src')?.trim() ?? '';
  if (img && rawSrc && !/^(?:https?:|data:|blob:)/i.test(rawSrc)) {
    hoveredImgSrc = rawSrc;
    const r = img.getBoundingClientRect();
    inspectImgBtn.style.left = `${Math.max(8, r.right - 98)}px`;
    inspectImgBtn.style.top = `${Math.max(42, r.top + 6)}px`;
    inspectImgBtn.hidden = false;
  } else if (!inspectImgBtn.matches(':hover')) {
    inspectImgBtn.hidden = true;
  }
});

scroller.addEventListener('scroll', () => {
  inspectImgBtn.hidden = true;
}, { passive: true });

article.addEventListener('click', (e) => {
  if (scroller.classList.contains('md-editing')) {
    return;
  }
  const target = e.target as Element | null;
  // Links inside a diagram stay links; anywhere else a click opens the fullscreen viewer.
  const box = target?.closest<HTMLElement>('.md-diagram');
  if (box && !target?.closest('a[href]') && openDiagram(box)) {
    e.preventDefault();
  }
});

// Interactive task-list checkboxes: toggle "- [ ]" <-> "- [x]" directly in the source document.
article.addEventListener('change', (e) => {
  const target = e.target;
  if (!(target instanceof HTMLInputElement) || target.type !== 'checkbox') {
    return;
  }
  const li = target.closest<HTMLElement>('li.task-list-item[data-line]');
  if (!li) {
    return;
  }
  segments.settle(li);
  const start = Number(li.dataset.line);
  const end = Number(li.dataset.lineEnd ?? start + 1);
  const lines = getSourceLines();
  if (!Number.isFinite(start) || start < 0 || start >= lines.length) {
    return;
  }
  const taskRe = /^(\s*(?:[-*+]|\d+[.)])\s+\[)([ xX])(\].*)$/;
  let hitLine = -1;
  for (let ln = start; ln < Math.min(lines.length, Math.max(start + 1, end)); ln++) {
    if (taskRe.test(lines[ln])) {
      hitLine = ln;
      break;
    }
  }
  if (hitLine < 0) {
    return;
  }
  const orig = lines[hitLine];
  const updated = orig.replace(taskRe, (_, p1: string, _state: string, p3: string) => `${p1}${target.checked ? 'x' : ' '}${p3}`);
  if (updated !== orig) {
    post({ type: 'editBlock', start: hitLine, end: hitLine + 1, text: updated, expected: orig });
  }
});

function updateDocStats() {
  // Word counts are kept per segment, so an edit only counts the text it changed.
  const totalWords = segments.words;
  const readMin = Math.max(1, Math.ceil(totalWords / 350));
  const lineCount = rawSource ? getSourceLines().length : 0;
  statusLabel.textContent = `${t('mdWords', totalWords.toLocaleString())} · ${t('mdReadMin', readMin)} · ${t('mdLines', lineCount.toLocaleString())}`;
}

// ---------------------------------------------------------------- rendering
//
// The host sends the document as segments (HTML that parses on its own, usually one top-level
// block) and patches them: an edit replaces the segments it touched and moves the source line
// numbers of the ones after it, so typing costs the size of the edit, not of the document.

type PatchMessage = Extract<HostMessage, { type: 'mdPatch' }>;

const segments = new SegmentView(article, {
  prepare(box) {
    adoptDiagramImages(box);
    decorateCodeBlocks(box);
    decorateHeadings(box);
    box.querySelectorAll<HTMLInputElement>('li.task-list-item input[type="checkbox"]').forEach((input) => {
      input.disabled = false;
    });
  },
  keep: keepDrawnDiagram,
  countWords: countDocumentWords,
});

let statusTimer: ReturnType<typeof setTimeout> | undefined;

function applyPatch(message: PatchMessage) {
  // Never change the document under an open block editor; catch up when it closes.
  if (editing) {
    deferredPatches.push(message);
    return;
  }
  if (message.source !== undefined) {
    rawSource = message.source;
    cachedSourceLines = undefined;
  } else if (message.sourceEdit) {
    const { from, to, text } = message.sourceEdit;
    rawSource = rawSource.slice(0, from) + text + rawSource.slice(to);
    cachedSourceLines = undefined;
  }
  if (message.escapedDecoded !== undefined) {
    escapedDecoded = message.escapedDecoded;
    escapedBanner.hidden = !escapedDecoded;
  }
  if (message.reset) {
    tableHighlight.clear();
    segments.reset();
  }
  if (message.ops.length) {
    // Marked cells may be replaced; start from a clean slate.
    tableHighlight.clear();
  }
  message.ops.forEach((op) => segments.apply(op));
  if (message.toc) {
    // Only line numbers moved: the outline shows the same entries.
    const same =
      message.toc.length === latestToc.length &&
      message.toc.every((e, i) => e.id === latestToc[i].id && e.text === latestToc[i].text && e.level === latestToc[i].level);
    latestToc = message.toc;
    if (!same) {
      renderToc(message.toc);
    }
  }
  invalidateLineIndex();
  if (!message.final) {
    return;
  }
  updateDocStats();
  if (message.ops.length) {
    find.refresh();
    findWidget.refreshCount();
  }
  const first = !mdInitialRendered;
  void Promise.all([drawDiagrams(), imagesSettled()]).then(
    () => {
      // The status walks the whole document: once rendering settles, not on every keystroke.
      clearTimeout(statusTimer);
      statusTimer = setTimeout(reportStatus, first ? 0 : 400);
    },
    (err) => post({ type: 'status', ok: false, detail: errorText(err) }),
  );
}

function reportStatus() {
  const failed = article.querySelectorAll('.md-diagram-error').length;
  const diagrams = article.querySelectorAll('.md-diagram > svg').length;
  const images = [...article.querySelectorAll('img')];
  const loaded = images.filter((img) => img.complete && img.naturalWidth > 0).length;
  mdInitialRendered = true;
  post({
    type: 'status',
    ok: failed === 0,
    detail:
      `${latestToc.length} headings, ${diagrams} diagrams, ` +
      `${article.querySelectorAll('.katex').length} formulas, ${loaded}/${images.length} images`,
    mode: scroller.classList.contains('md-editing') ? 'edit' : 'read',
    overlays: overlayStack.getOpenIds(),
  });
}

/** Resolves once every image has loaded or failed (bounded, so a slow host cannot stall it). */
function imagesSettled(): Promise<void> {
  const pending = [...article.querySelectorAll('img')].filter((img) => !img.complete);
  if (!pending.length) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    let left = pending.length;
    const timer = setTimeout(resolve, 5000);
    const done = () => {
      if (--left <= 0) {
        clearTimeout(timer);
        resolve();
      }
    };
    for (const img of pending) {
      img.addEventListener('load', done, { once: true });
      img.addEventListener('error', done, { once: true });
    }
  });
}

function renderToc(toc: TocEntry[]) {
  outline.setItems(toc.map((e) => ({ level: e.level, text: e.text, key: e.id })));
  updateActiveHeading();
}

// ---------------------------------------------------------------- diagrams

function drawDiagrams(): Promise<void> {
  return renderDiagrams(article, invalidateLineIndex);
}

onThemeChange(() => void drawDiagrams());
// Switching the preview theme (GitHub, paper, ...) recolours Mermaid diagrams.
onAppearanceChange(() => void drawDiagrams());

// ---------------------------------------------------------------- scroll sync

interface LineMark {
  line: number;
  top: number;
  node?: HTMLElement;
}

let lineIndex: LineMark[] | undefined;
/** scrollTop we set ourselves; the scroll event it causes must not be echoed back to the editor. */
let programmaticTop: number | undefined;

function invalidateLineIndex() {
  lineIndex = undefined;
}

/**
 * Line positions of the top-level blocks; the lines inside a block are only measured for the
 * block at hand, which keeps the index cheap to rebuild after every edit.
 */
function getLineIndex(): LineMark[] {
  if (!lineIndex) {
    const base = scroller.getBoundingClientRect().top - scroller.scrollTop;
    lineIndex = [];
    for (const node of article.children) {
      const line = (node as HTMLElement).dataset?.line;
      if (line === undefined) {
        continue;
      }
      const top = node.getBoundingClientRect().top - base;
      const last = lineIndex[lineIndex.length - 1];
      if (!last || (Number(line) > last.line && top >= last.top)) {
        lineIndex.push({ line: Number(line), top, node: node as HTMLElement });
      }
    }
  }
  return lineIndex;
}

/** Top-level mark `i` refined with the lines inside its block, then the next block's mark. */
function marksAround(index: LineMark[], i: number): LineMark[] {
  const block = index[i];
  if (block.node) {
    segments.settle(block.node);
  }
  const base = scroller.getBoundingClientRect().top - scroller.scrollTop;
  const marks: LineMark[] = [block];
  for (const node of block.node?.querySelectorAll<HTMLElement>('[data-line]') ?? []) {
    const line = Number(node.dataset.line);
    const top = node.getBoundingClientRect().top - base;
    const last = marks[marks.length - 1];
    // Nested blocks share lines; keep the marks strictly increasing in both dimensions.
    if (line > last.line && top >= last.top && (!index[i + 1] || (line < index[i + 1].line && top <= index[i + 1].top))) {
      marks.push({ line, top });
    }
  }
  if (index[i + 1]) {
    marks.push(index[i + 1]);
  }
  return marks;
}

new ResizeObserver(invalidateLineIndex).observe(article);
article.addEventListener('load', invalidateLineIndex, true); // images

function scrollToLine(line: number) {
  const blocks = getLineIndex();
  if (!blocks.length) {
    return;
  }
  let b = 0;
  while (b + 1 < blocks.length && blocks[b + 1].line <= line) {
    b++;
  }
  const index = marksAround(blocks, b);
  let i = 0;
  while (i + 1 < index.length && index[i + 1].line <= line) {
    i++;
  }
  const prev = index[i];
  const next = index[i + 1];
  let top = prev.top;
  if (line <= blocks[0].line) {
    top = line <= 0 ? 0 : blocks[0].top;
  } else if (next) {
    top += ((line - prev.line) / (next.line - prev.line)) * (next.top - prev.top);
  }
  scroller.scrollTop = top;
  // Read back: the browser clamps and rounds the value.
  programmaticTop = scroller.scrollTop;
}

function lineAtScrollTop(): number {
  const blocks = getLineIndex();
  const y = scroller.scrollTop;
  if (!blocks.length || y <= 0) {
    return 0;
  }
  let b = 0;
  while (b + 1 < blocks.length && blocks[b + 1].top <= y) {
    b++;
  }
  const index = marksAround(blocks, b);
  let i = 0;
  while (i + 1 < index.length && index[i + 1].top <= y) {
    i++;
  }
  const prev = index[i];
  const next = index[i + 1];
  if (!next || next.top === prev.top) {
    return prev.line;
  }
  return prev.line + ((y - prev.top) / (next.top - prev.top)) * (next.line - prev.line);
}

function updateActiveHeading() {
  const y = scroller.getBoundingClientRect().top + 12;
  let active: string | undefined;
  for (const heading of article.querySelectorAll<HTMLElement>('h1[id],h2[id],h3[id],h4[id],h5[id],h6[id]')) {
    if (heading.getBoundingClientRect().top > y) {
      break;
    }
    active = heading.id;
  }
  outline.setActive(active);
  breadcrumb.update(headingPath(latestToc, active));
}

let scrollFrame = 0;
scroller.addEventListener('scroll', () => {
  if (scrollFrame) {
    return;
  }
  scrollFrame = requestAnimationFrame(() => {
    scrollFrame = 0;
    updateActiveHeading();
    if (programmaticTop !== undefined && Math.abs(scroller.scrollTop - programmaticTop) < 2) {
      return;
    }
    programmaticTop = undefined;
    post({ type: 'revealLine', line: lineAtScrollTop() });
  });
});

// ---------------------------------------------------------------- links

function scrollToAnchor(hash: string) {
  let id = hash.slice(1);
  try {
    id = decodeURIComponent(id);
  } catch {
    // use as-is
  }
  const target = document.getElementById(id) ?? document.getElementsByName(id)[0];
  target?.scrollIntoView({ block: 'start' });
}

// With <base> pointing at the document folder, every link (even "#x") would navigate
// the webview away, so all clicks are handled here.
document.addEventListener('click', (event) => {
  const link = (event.target as Element | null)?.closest?.('a[href]');
  if (!link) {
    return;
  }
  event.preventDefault();
  const href = link.getAttribute('href') ?? '';
  if (href.startsWith('#')) {
    scrollToAnchor(href);
  } else if (href) {
    post({ type: 'openLink', href });
  }
});

// ---------------------------------------------------------------- messages

onMessage((message) => {
  if (message.type === 'mdPatch') {
    applyPatch(message);
  } else if (message.type === 'scrollTo') {
    scrollToLine(message.line);
  } else if (message.type === 'viewState') {
    view.set(message.split ? 'split' : 'preview');
  } else if (message.type === 'diagramFiles') {
    staleDiagramFiles(article);
    void drawDiagrams();
  }
});

post({ type: 'ready' });
