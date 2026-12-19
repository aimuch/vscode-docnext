// Transient messages, stacked like Sonner: the newest in front, older ones tucked behind it,
// fanning out (and pausing) while the pointer is over them. They float, so content never moves.
import { el, t } from './api';
import { icons } from './icons';

export type ToastKind = 'info' | 'success' | 'error';

const MAX_VISIBLE = 3;
const GAP = 10;

interface Toast {
  node: HTMLElement;
  remaining: number;
  startedAt: number;
  timer?: ReturnType<typeof setTimeout>;
}

let host: HTMLElement | undefined;
/** Newest first. */
let toasts: Toast[] = [];
let expanded = false;

function layout(): void {
  let offset = 0;
  const front = toasts[0]?.node.offsetHeight ?? 0;
  toasts.forEach(({ node }, i) => {
    node.style.setProperty('--i', String(i));
    node.style.setProperty('--offset', `${offset}px`);
    node.style.setProperty('--front', `${front}px`);
    node.style.zIndex = String(100 - i);
    node.classList.toggle('dv-toast-buried', i >= MAX_VISIBLE);
    offset += node.offsetHeight + GAP;
  });
  // Covers the gaps between fanned-out toasts, so the pointer can travel across them.
  host!.style.height = expanded ? `${Math.max(0, offset - GAP)}px` : `${front}px`;
}

function remove(toast: Toast): void {
  if (!toasts.includes(toast)) {
    return;
  }
  clearTimeout(toast.timer);
  toasts = toasts.filter((x) => x !== toast);
  toast.node.classList.add('dv-toast-out');
  setTimeout(() => toast.node.remove(), 260);
  if (!toasts.length) {
    setExpanded(false);
  }
  layout();
}

function run(toast: Toast): void {
  clearTimeout(toast.timer);
  toast.startedAt = performance.now();
  toast.timer = setTimeout(() => remove(toast), toast.remaining);
}

function setExpanded(on: boolean): void {
  if (on === expanded) {
    return;
  }
  expanded = on;
  host!.classList.toggle('dv-toasts-open', on);
  for (const toast of toasts) {
    if (on) {
      clearTimeout(toast.timer);
      toast.remaining = Math.max(800, toast.remaining - (performance.now() - toast.startedAt));
    } else {
      run(toast);
    }
  }
  layout();
}

export function showToast(text: string, opts: { kind?: ToastKind; duration?: number } = {}): void {
  const kind = opts.kind ?? 'info';
  if (!host) {
    host = el('div', { class: 'dv-toasts' });
    host.setAttribute('role', 'status');
    host.setAttribute('aria-live', 'polite');
    host.addEventListener('pointerenter', () => setExpanded(true));
    host.addEventListener('pointerleave', () => setExpanded(false));
  }
  if (!host.isConnected) {
    document.body.append(host);
  }
  // The same message again only restarts its time.
  const same = toasts.find((x) => x.node.querySelector('.dv-toast-text')?.textContent === text);
  if (same) {
    same.remaining = opts.duration ?? 3500;
    run(same);
    return;
  }
  const icon = el('span', { class: 'dv-toast-icon' });
  icon.innerHTML = icons[kind === 'success' ? 'check' : kind === 'error' ? 'close' : 'info'];
  const close = el('button', { class: 'dv-toast-close', title: t('close') });
  close.type = 'button';
  close.innerHTML = icons.close;
  const node = el('div', { class: `dv-toast dv-toast-${kind}` }, [
    icon,
    el('span', { class: 'dv-toast-text', text }),
    close,
  ]);
  const toast: Toast = { node, remaining: opts.duration ?? 3500, startedAt: 0 };
  close.addEventListener('click', () => remove(toast));
  host.prepend(node);
  toasts.unshift(toast);
  layout();
  if (!expanded) {
    run(toast);
  }
}
