// Floating selection renderer for DocNext webviews:
// When the user selects an escaped string (e.g. JSON-encoded prompt text with `\n`, `\"`, `### ...`),
// opens an interactive floating popover rendering the unescaped Markdown with one-click copy.
import { looksLikeEscapedString, renderSimpleMarkdownHtml, unescapeRichString } from '../../common/escapedString';
import { el, t } from './api';
import { overlayStack } from './overlayStack';
import { iconButton } from './ui';

/** Copies both rich HTML (for docs/Word/Notion) and clean unescaped plain text to clipboard. */
export async function copyRenderedContent(html: string, plainText: string): Promise<boolean> {
  try {
    if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
      await navigator.clipboard.write([
        new ClipboardItem({
          'text/html': new Blob([html], { type: 'text/html' }),
          'text/plain': new Blob([plainText], { type: 'text/plain' }),
        }),
      ]);
      return true;
    }
  } catch {
    // Fall through to plain text clipboard write.
  }
  try {
    await navigator.clipboard.writeText(plainText);
    return true;
  } catch {
    return false;
  }
}

export interface SelectionRenderHandle {
  close(): void;
  showForText(rawText: string, anchorRect: { left: number; top: number; bottom: number; right: number }): void;
  destroy(): void;
}

/**
 * Attaches a floating render popover to `root` (and optional `<input>`/`<textarea>` elements).
 * Highlighting any escaped string opens the popover near the selection with rendered Markdown + copy buttons.
 */
export function attachSelectionRenderPopover(
  root: HTMLElement,
  extraInputs: (HTMLInputElement | HTMLTextAreaElement)[] = [],
): SelectionRenderHandle {
  const popover = el('div', { class: 'dv-sel-render-pop' });
  popover.setAttribute('role', 'dialog');
  popover.setAttribute('aria-label', t('selectionRenderTitle'));
  popover.hidden = true;

  const titleEl = el('span', { class: 'dv-sel-render-title', text: t('selectionRenderTitle') });
  const copyRenderedBtn = el('button', { class: 'dv-btn dv-btn-primary', text: t('copyRendered') });
  copyRenderedBtn.type = 'button';
  const copyTextBtn = el('button', { class: 'dv-btn', text: t('copyUnescaped') });
  copyTextBtn.type = 'button';

  let currentHtml = '';
  let currentPlain = '';
  let lastShownRaw = '';
  let hideTimer: ReturnType<typeof setTimeout> | undefined;

  const close = () => {
    if (!popover.hidden) {
      popover.hidden = true;
      overlayStack.remove('selectionRenderPopover');
    }
  };

  const closeBtn = iconButton('close', t('close'), close);
  const head = el('div', { class: 'dv-sel-render-head' }, [
    titleEl,
    el('div', { class: 'dv-spacer' }),
    copyRenderedBtn,
    copyTextBtn,
    closeBtn,
  ]);
  const body = el('div', { class: 'dv-sel-render-body' });
  popover.append(head, body);
  document.body.append(popover);

  const flashBtn = (btn: HTMLButtonElement, baseLabel: string) => {
    btn.textContent = t('copied');
    setTimeout(() => {
      btn.textContent = baseLabel;
    }, 1500);
  };

  copyRenderedBtn.addEventListener('click', () => {
    void copyRenderedContent(currentHtml, currentPlain).then((ok) => {
      if (ok) flashBtn(copyRenderedBtn, t('copyRendered'));
    });
  });

  copyTextBtn.addEventListener('click', () => {
    void navigator.clipboard?.writeText(currentPlain).then(() => {
      flashBtn(copyTextBtn, t('copyUnescaped'));
    });
  });

  const positionPopover = (rect: { left: number; top: number; bottom: number; right: number }) => {
    const pad = 10;
    const vw = window.innerWidth || 800;
    const vh = window.innerHeight || 600;
    const width = Math.min(540, vw - pad * 2);
    popover.style.width = `${width}px`;
    popover.style.left = `${Math.max(pad, Math.min(rect.left, vw - width - pad))}px`;
    const spaceBelow = vh - rect.bottom - pad;
    const maxH = Math.min(420, Math.max(200, Math.max(spaceBelow, rect.top - pad) - 8));
    popover.style.maxHeight = `${maxH}px`;
    if (spaceBelow >= 200 || spaceBelow >= rect.top) {
      popover.style.top = `${Math.min(vh - pad - 120, rect.bottom + 8)}px`;
      popover.style.bottom = 'auto';
    } else {
      popover.style.top = 'auto';
      popover.style.bottom = `${Math.max(pad, vh - rect.top + 8)}px`;
    }
  };

  const showForText = (
    rawText: string,
    anchorRect: { left: number; top: number; bottom: number; right: number },
  ) => {
    const decoded = unescapeRichString(rawText);
    if (!decoded.decoded) {
      return;
    }
    currentPlain = decoded.text.trim();
    currentHtml = renderSimpleMarkdownHtml(currentPlain);
    body.innerHTML = currentHtml;
    popover.hidden = false;
    positionPopover(anchorRect);
    overlayStack.push({
      id: 'selectionRenderPopover',
      isOpen: () => !popover.hidden,
      close,
    });
  };

  const checkDomSelection = () => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      return;
    }
    const anchor = sel.anchorNode;
    if (!anchor || !root.contains(anchor)) {
      return;
    }
    const raw = sel.toString();
    if (!looksLikeEscapedString(raw)) {
      return;
    }
    if (!popover.hidden && raw === lastShownRaw) {
      return;
    }
    lastShownRaw = raw;
    const rect = sel.getRangeAt(0).getBoundingClientRect();
    showForText(raw, rect);
  };

  const checkInputSelection = (input: HTMLInputElement | HTMLTextAreaElement) => {
    const start = input.selectionStart ?? 0;
    const end = input.selectionEnd ?? 0;
    if (end <= start) return;
    const raw = input.value.slice(start, end);
    if (!looksLikeEscapedString(raw)) return;
    lastShownRaw = raw;
    showForText(raw, input.getBoundingClientRect());
  };

  const onMouseUp = (e: MouseEvent) => {
    if (popover.contains(e.target as Node)) return;
    clearTimeout(hideTimer);
    hideTimer = setTimeout(checkDomSelection, 40);
  };

  const onMouseDown = (e: MouseEvent) => {
    if (!popover.hidden && !popover.contains(e.target as Node)) {
      lastShownRaw = '';
      close();
    }
  };

  root.addEventListener('mouseup', onMouseUp);
  document.addEventListener('mousedown', onMouseDown);

  const inputHandlers: [HTMLInputElement | HTMLTextAreaElement, () => void][] = [];
  for (const inp of extraInputs) {
    const handler = () => checkInputSelection(inp);
    inp.addEventListener('mouseup', handler);
    inp.addEventListener('keyup', handler);
    inputHandlers.push([inp, handler]);
  }

  return {
    close,
    showForText,
    destroy: () => {
      clearTimeout(hideTimer);
      root.removeEventListener('mouseup', onMouseUp);
      document.removeEventListener('mousedown', onMouseDown);
      for (const [inp, handler] of inputHandlers) {
        inp.removeEventListener('mouseup', handler);
        inp.removeEventListener('keyup', handler);
      }
      close();
      popover.remove();
    },
  };
}
