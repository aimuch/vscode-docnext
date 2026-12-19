// Empty, error and loading states. The empty state follows shadcn/ui's "Empty" (MIT): an icon
// tile, one line saying what is missing, one line on what to do, and the action itself.
import { el } from './api';
import { icons, type IconName } from './icons';

export interface EmptyOptions {
  icon: IconName;
  title: string;
  description?: string;
  action?: { label: string; icon?: IconName; onClick: () => void };
  /** Extra classes. */
  className?: string;
}

export function emptyState(opts: EmptyOptions): HTMLElement {
  const media = el('span', { class: 'dv-empty-icon' });
  media.innerHTML = icons[opts.icon];
  const node = el('div', { class: `dv-empty ${opts.className ?? ''}`.trim() }, [
    media,
    el('div', { class: 'dv-empty-title', text: opts.title }),
  ]);
  if (opts.description) {
    node.append(el('div', { class: 'dv-empty-text', text: opts.description }));
  }
  if (opts.action) {
    const { label, icon, onClick } = opts.action;
    const button = el('button', { class: 'dv-btn dv-btn-outline' });
    button.type = 'button';
    if (icon) {
      button.innerHTML = icons[icon];
    }
    button.append(el('span', { text: label }));
    button.addEventListener('click', onClick);
    node.append(button);
  }
  return node;
}
