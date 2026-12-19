// FLIP animation for lists that are rebuilt from scratch: remember where each keyed row was,
// then let the new rows glide from there.

const DURATION = 220;

export function flipRows(container: HTMLElement, selector: string, keyOf: (row: HTMLElement) => string, rebuild: () => void): void {
  const before = new Map<string, DOMRect>();
  const offset = container.scrollTop;
  for (const row of container.querySelectorAll<HTMLElement>(selector)) {
    before.set(keyOf(row), row.getBoundingClientRect());
  }
  rebuild();
  if (!before.size || matchMedia('(prefers-reduced-motion: reduce)').matches) {
    return;
  }
  const scrolled = container.scrollTop - offset;
  for (const row of container.querySelectorAll<HTMLElement>(selector)) {
    const from = before.get(keyOf(row));
    const to = row.getBoundingClientRect();
    const dx = from ? from.left - to.left : 0;
    const dy = from ? from.top - to.top - scrolled : 0;
    if (from && (Math.abs(dx) > 1 || Math.abs(dy) > 1)) {
      row.animate?.([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], {
        duration: DURATION,
        easing: 'cubic-bezier(0.23, 1, 0.32, 1)',
      });
    }
  }
}
