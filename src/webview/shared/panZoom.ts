// Pan & zoom stage for diagrams: fits the content on open, zooms around the pointer, drags
// to pan, and keeps fitting while the pane is resized until the user takes over.

const MIN_SCALE = 0.05;
const MAX_SCALE = 16;
const STAGE_PADDING = 24;

export interface PanZoomOptions {
  onChange?: (scale: number) => void;
  /** Plain wheel pans and Ctrl/Cmd+wheel (or pinch) zooms; with false every wheel zooms. */
  wheelPans?: boolean;
  /** Largest scale "fit" may pick for small content. */
  maxFit?: number;
}

export class PanZoom {
  private scale = 1;
  private x = 0;
  private y = 0;
  private width = 1;
  private height = 1;
  /** The view still follows the stage size (the user has not moved it). */
  private fitted = true;
  private readonly layer = document.createElement('div');

  constructor(
    readonly stage: HTMLElement,
    private readonly opts: PanZoomOptions = {},
  ) {
    stage.classList.add('dv-panzoom');
    this.layer.className = 'dv-panzoom-layer';
    stage.append(this.layer);
    stage.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    stage.addEventListener('pointerdown', (e) => this.onPointerDown(e));
    stage.addEventListener('dblclick', (e) => {
      if (this.fitted && Math.abs(this.scale - 1) > 0.01) {
        this.zoomTo(1, e.clientX, e.clientY);
      } else {
        this.fit();
      }
    });
    new ResizeObserver(() => {
      if (this.fitted) {
        this.fit();
      }
    }).observe(stage);
  }

  get value(): number {
    return this.scale;
  }

  /** Shows new content. `keepView` holds zoom and position (live edits of the same diagram). */
  setContent(node: Element, width: number, height: number, keepView = false): void {
    this.layer.replaceChildren(node);
    this.width = Math.max(1, width);
    this.height = Math.max(1, height);
    this.layer.style.width = `${this.width}px`;
    this.layer.style.height = `${this.height}px`;
    if (keepView && !this.fitted) {
      this.apply();
    } else {
      this.fit();
    }
  }

  fit(): void {
    const { clientWidth: w, clientHeight: h } = this.stage;
    this.fitted = true;
    if (!w || !h) {
      return;
    }
    const room = (side: number) => Math.max(40, side - STAGE_PADDING * 2);
    this.scale = Math.max(
      MIN_SCALE,
      Math.min(this.opts.maxFit ?? 1, room(w) / this.width, room(h) / this.height),
    );
    this.x = (w - this.width * this.scale) / 2;
    this.y = (h - this.height * this.scale) / 2;
    this.apply();
  }

  /** Zooms to `scale`, keeping the point under (clientX, clientY) — or the centre — in place. */
  zoomTo(scale: number, clientX?: number, clientY?: number): void {
    const rect = this.stage.getBoundingClientRect();
    const px = clientX === undefined ? rect.width / 2 : clientX - rect.left;
    const py = clientY === undefined ? rect.height / 2 : clientY - rect.top;
    const next = Math.max(MIN_SCALE, Math.min(MAX_SCALE, scale));
    this.x = px - ((px - this.x) * next) / this.scale;
    this.y = py - ((py - this.y) * next) / this.scale;
    this.scale = next;
    this.fitted = false;
    this.apply();
  }

  zoomBy(factor: number): void {
    this.zoomTo(this.scale * factor);
  }

  private apply(): void {
    // Never let the drawing be lost outside the stage.
    const { clientWidth: w, clientHeight: h } = this.stage;
    const keep = 48;
    this.x = Math.min(w - keep, Math.max(keep - this.width * this.scale, this.x));
    this.y = Math.min(h - keep, Math.max(keep - this.height * this.scale, this.y));
    this.layer.style.transform = `translate(${this.x}px, ${this.y}px) scale(${this.scale})`;
    this.opts.onChange?.(this.scale);
  }

  private onWheel(e: WheelEvent): void {
    e.preventDefault();
    const unit = e.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : e.deltaMode === WheelEvent.DOM_DELTA_PAGE ? 400 : 1;
    if (this.opts.wheelPans && !e.ctrlKey && !e.metaKey) {
      const swap = e.shiftKey && !e.deltaX;
      this.x -= (swap ? e.deltaY : e.deltaX) * unit;
      this.y -= (swap ? 0 : e.deltaY) * unit;
      this.fitted = false;
      this.apply();
      return;
    }
    // A mouse notch is ~100px, a trackpad pinch sends many tiny steps: scale with the delta.
    const speed = e.ctrlKey && Math.abs(e.deltaY) < 50 ? 0.01 : 0.0018;
    const delta = Math.max(-150, Math.min(150, e.deltaY * unit));
    this.zoomTo(this.scale * Math.exp(-delta * speed), e.clientX, e.clientY);
  }

  private onPointerDown(e: PointerEvent): void {
    if (e.button !== 0 && e.button !== 1) {
      return;
    }
    e.preventDefault();
    const startX = e.clientX - this.x;
    const startY = e.clientY - this.y;
    let moved = false;
    const move = (ev: PointerEvent) => {
      if (!moved && Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < 3) {
        return;
      }
      moved = true;
      this.stage.classList.add('dv-panning');
      this.x = ev.clientX - startX;
      this.y = ev.clientY - startY;
      this.fitted = false;
      this.apply();
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      this.stage.classList.remove('dv-panning');
      if (moved) {
        // A drag must not count as a click on a link inside the diagram.
        const swallow = (ev: MouseEvent) => {
          ev.preventDefault();
          ev.stopPropagation();
        };
        window.addEventListener('click', swallow, { capture: true, once: true });
        setTimeout(() => window.removeEventListener('click', swallow, { capture: true }), 0);
      }
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  }
}
