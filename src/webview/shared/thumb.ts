// Sliding highlight behind the selected button of a segmented control or tab list
// (the moving "thumb" of shadcn/ui tabs), positioned with transforms only.

interface Box {
  x: number;
  width: number;
}

const SELECTED = ':scope > [aria-pressed="true"], :scope > [aria-selected="true"]';
/** Last position per control name: the settings drawer rebuilds its controls on every change,
    and the new thumb continues from where the old one was. */
const lastBox = new Map<string, Box & { at: number }>();

export function slidingThumb(container: HTMLElement, className: string): void {
  if (typeof ResizeObserver === 'undefined') {
    return;
  }
  const thumb = document.createElement('span');
  thumb.className = className;
  thumb.setAttribute('aria-hidden', 'true');
  container.prepend(thumb);
  const name = container.getAttribute('aria-label') ?? '';
  let placed = false;

  const set = (box: Box) => {
    thumb.style.width = `${box.width}px`;
    thumb.style.transform = `translateX(${box.x}px)`;
  };
  const place = () => {
    const target = container.querySelector<HTMLElement>(SELECTED);
    const box = target && { x: target.offsetLeft, width: target.offsetWidth };
    container.classList.toggle('dv-has-thumb', Boolean(box?.width));
    if (!box?.width) {
      placed = false;
      return;
    }
    if (!placed) {
      // First layout: no animation, unless this control just replaced its previous self.
      const previous = name ? lastBox.get(name) : undefined;
      thumb.style.transition = 'none';
      set(previous && performance.now() - previous.at < 600 ? previous : box);
      void thumb.offsetWidth;
      thumb.style.transition = '';
      placed = true;
    }
    set(box);
    if (name) {
      lastBox.set(name, { ...box, at: performance.now() });
    }
  };
  new MutationObserver(() => {
    if (name && lastBox.has(name)) {
      lastBox.get(name)!.at = performance.now();
    }
    place();
  }).observe(container, { subtree: true, attributeFilter: ['aria-pressed', 'aria-selected', 'hidden'] });
  new ResizeObserver(place).observe(container);
}
