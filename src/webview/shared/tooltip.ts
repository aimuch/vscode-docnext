// Tooltips for DocNext's own controls: quicker than the native ones, themed, and they set the
// shortcut apart. As in Radix / Base UI, the first one waits a moment and neighbours then
// follow at once. Works from existing `title` attributes, so controls need no extra code.

const OPEN_DELAY = 420;
/** Moving to another control within this time shows its tooltip immediately. */
const SKIP_DELAY = 320;
const GAP = 7;
/** Document content keeps its native tooltips. */
const CONTENT = '.markdown-body, .grid, .dv-stage, iframe';
const SHORTCUT_RE =
  /^(.*?)\s*[（(]\s*((?:(?:Ctrl|Cmd|Alt|Shift|Option|⌘|⇧|⌥|⌃)[^()（）]{0,24})|F\d{1,2}|Esc|Enter|Space|[[\]+\-0-9])\s*[)）]$/i;

let tip: HTMLElement | undefined;
let anchor: HTMLElement | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;
let hiddenAt = -Infinity;
let installed = false;
/** Focus moved by Tab: only then does a focused control show its tooltip. */
let tabbing = false;

/** Label and shortcut of a tooltip text such as "Find (Ctrl+F)". */
export function splitShortcut(text: string): { label: string; keys?: string } {
  const match = SHORTCUT_RE.exec(text.trim());
  return match && match[1] ? { label: match[1], keys: match[2] } : { label: text.trim() };
}

/** Tooltip text of a control, wherever it currently lives. */
export function tooltipText(node: HTMLElement): string {
  return node.getAttribute('title') || node.dataset.dvTip || '';
}

function target(from: EventTarget | null): HTMLElement | undefined {
  const node = from instanceof Element ? from.closest<HTMLElement>('[title], [data-dv-tip]') : null;
  return node instanceof HTMLElement && !node.closest(CONTENT) ? node : undefined;
}

function hide(): void {
  clearTimeout(timer);
  if (anchor && tip && !tip.hidden) {
    tip.hidden = true;
    hiddenAt = performance.now();
  }
  anchor = undefined;
}

function show(node: HTMLElement): void {
  const text = node.dataset.dvTip ?? '';
  const { label, keys } = splitShortcut(text);
  // Nothing to add when the control already shows this text in full.
  if (!label || (node.textContent?.trim() === text && node.scrollWidth <= node.clientWidth)) {
    return;
  }
  tip ??= document.createElement('div');
  tip.className = 'dv-tip';
  tip.setAttribute('role', 'tooltip');
  tip.replaceChildren(label);
  if (keys) {
    const kbd = document.createElement('kbd');
    kbd.className = 'dv-kbd';
    kbd.textContent = keys;
    tip.append(kbd);
  }
  if (!tip.isConnected) {
    document.body.append(tip);
  }
  tip.hidden = false;
  const a = node.getBoundingClientRect();
  const { offsetWidth: w, offsetHeight: h } = tip;
  const below = a.bottom + GAP + h <= window.innerHeight - 4;
  tip.dataset.side = below ? 'bottom' : 'top';
  tip.style.left = `${Math.round(Math.max(6, Math.min(window.innerWidth - w - 6, a.left + a.width / 2 - w / 2)))}px`;
  tip.style.top = `${Math.round(below ? a.bottom + GAP : a.top - GAP - h)}px`;
}

function enter(node: HTMLElement, immediate: boolean): void {
  // Taking over the text stops the native tooltip from appearing as well. Controls update
  // `title` when their state changes, so it is picked up again on every visit.
  const title = node.getAttribute('title');
  if (title !== null) {
    node.dataset.dvTip = title;
    node.removeAttribute('title');
    if (title && !node.hasAttribute('aria-label') && !node.textContent?.trim()) {
      node.setAttribute('aria-label', title);
    }
  }
  if (node === anchor) {
    return;
  }
  hide();
  anchor = node;
  const wait = immediate || performance.now() - hiddenAt < SKIP_DELAY ? 0 : OPEN_DELAY;
  timer = setTimeout(() => {
    if (anchor === node && node.isConnected && node.getAttribute('aria-expanded') !== 'true') {
      show(node);
    }
  }, wait);
}

export function installTooltips(): void {
  if (installed) {
    return;
  }
  installed = true;
  document.addEventListener('pointerover', (e) => {
    if (e.pointerType === 'touch') {
      return;
    }
    const node = target(e.target);
    if (node) {
      enter(node, false);
    } else if (anchor) {
      hide();
    }
  });
  document.documentElement.addEventListener('pointerleave', hide);
  document.addEventListener('focusin', (e) => {
    const node = target(e.target);
    if (node && tabbing && e.target instanceof Element && e.target.matches(':focus-visible') && node.matches('button')) {
      enter(node, true);
    }
  });
  document.addEventListener('focusout', hide);
  document.addEventListener('pointerdown', hide, true);
  document.addEventListener(
    'keydown',
    (e) => {
      tabbing = e.key === 'Tab';
      hide();
    },
    true,
  );
  document.addEventListener('pointerdown', () => (tabbing = false), true);
  document.addEventListener('scroll', hide, { capture: true, passive: true });
}
