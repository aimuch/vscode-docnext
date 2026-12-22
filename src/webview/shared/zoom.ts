import { el, t } from "./api";
import { overlayStack } from "./overlayStack";
import { iconButton } from "./ui";

export interface ZoomControl {
  /** Elements to append to a toolbar. */
  nodes: HTMLElement[];
  get value(): number;
  set(value: number): void;
}

const STEPS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4];

const PRESETS = [0.5, 0.75, 1, 1.25, 1.5, 2];
let zoomSeq = 0;

/** Slider position (0–1000) for a zoom value: logarithmic, so 100% sits in the middle. */
export function sliderPosition(value: number): number {
  const lo = Math.log(STEPS[0]);
  const hi = Math.log(STEPS[STEPS.length - 1]);
  return Math.round(((Math.log(value) - lo) / (hi - lo)) * 1000);
}

export function sliderValue(position: number): number {
  const lo = Math.log(STEPS[0]);
  const hi = Math.log(STEPS[STEPS.length - 1]);
  const raw = Math.exp(lo + (position / 1000) * (hi - lo));
  // Snap to whole 5 % steps, and onto a preset when close to it.
  const near = STEPS.find((s) => Math.abs(s - raw) / s < 0.035);
  return near ?? Math.round(raw * 20) / 20;
}

/**
 * Zoom out / percentage / zoom in. The percentage opens a slider with presets.
 * Ctrl/Cmd + wheel over `wheelTarget` also zooms.
 */
export function createZoom(onChange: (value: number) => void, wheelTarget?: HTMLElement, initial = 1): ZoomControl {
  let value = initial;
  const overlayId = `zoomPopover-${++zoomSeq}`;
  const label = el("button", { class: "dv-btn dv-label dv-zoom-label", title: t("zoomPresets") });
  label.type = "button";
  label.setAttribute("aria-haspopup", "dialog");
  label.setAttribute("aria-expanded", "false");

  // ---- popover: slider, presets and reset
  const readout = el("span", { class: "dv-zoom-readout" });
  const slider = el("input", { class: "dv-slider" });
  slider.type = "range";
  slider.min = "0";
  slider.max = "1000";
  slider.setAttribute("aria-label", t("zoomPresets"));
  slider.addEventListener("input", () => set(sliderValue(Number(slider.value))));
  // Keys move between the zoom steps; the native range step is too fine for that.
  slider.addEventListener("keydown", (e) => {
    const dir = { ArrowRight: 1, ArrowUp: 1, PageUp: 1, ArrowLeft: -1, ArrowDown: -1, PageDown: -1 }[e.key];
    if (dir) {
      e.preventDefault();
      step(dir as 1 | -1);
    } else if (e.key === "Home" || e.key === "End") {
      e.preventDefault();
      set(e.key === "Home" ? STEPS[0] : STEPS[STEPS.length - 1]);
    }
  });
  const presetButtons = PRESETS.map((p) => {
    const b = el("button", { class: "dv-seg-btn", text: `${p * 100}%` });
    b.type = "button";
    b.addEventListener("click", () => set(p));
    return b;
  });
  const presets = el("div", { class: "dv-seg dv-seg-wide dv-zoom-presets" }, presetButtons);
  presets.setAttribute("role", "group");
  presets.setAttribute("aria-label", t("zoomPresets"));
  const reset = el("button", { class: "dv-btn dv-btn-outline dv-zoom-reset", text: t("zoomReset") });
  reset.type = "button";
  reset.addEventListener("click", () => set(1));
  const popover = el("div", { class: "dv-menu dv-zoom-pop" }, [
    el("div", { class: "dv-zoom-pop-head" }, [el("span", { class: "dv-menu-title", text: t("zoomPresets") }), readout]),
    slider,
    presets,
    reset,
  ]);
  popover.setAttribute("role", "dialog");
  popover.setAttribute("aria-label", t("zoomPresets"));
  popover.hidden = true;

  const onOutside = (e: PointerEvent) => {
    if (!popover.contains(e.target as Node) && !label.contains(e.target as Node)) {
      close();
    }
  };
  function close() {
    if (popover.hidden) {
      return;
    }
    popover.hidden = true;
    label.setAttribute("aria-expanded", "false");
    document.removeEventListener("pointerdown", onOutside, true);
    overlayStack.remove(overlayId);
  }
  function open() {
    if (!popover.isConnected) {
      document.body.append(popover);
    }
    popover.hidden = false;
    label.setAttribute("aria-expanded", "true");
    const r = label.getBoundingClientRect();
    const w = popover.offsetWidth;
    popover.style.left = `${Math.max(8, Math.min(window.innerWidth - w - 8, r.left + r.width / 2 - w / 2))}px`;
    popover.style.top = `${r.bottom + 6}px`;
    document.addEventListener("pointerdown", onOutside, true);
    overlayStack.push({ id: overlayId, isOpen: () => !popover.hidden, close, restoreFocus: () => label });
    slider.focus();
  }
  label.addEventListener("click", () => (popover.hidden ? open() : close()));

  function sync() {
    const text = `${Math.round(value * 100)}%`;
    label.textContent = text;
    readout.textContent = text;
    slider.value = String(sliderPosition(value));
    slider.style.setProperty("--fill", `${Number(slider.value) / 10}%`);
    presetButtons.forEach((b, i) => b.setAttribute("aria-pressed", String(Math.abs(PRESETS[i] - value) < 0.001)));
  }

  function set(next: number) {
    value = Math.min(STEPS[STEPS.length - 1], Math.max(STEPS[0], next));
    sync();
    onChange(value);
  }

  function step(dir: 1 | -1) {
    const next = dir > 0 ? STEPS.find((s) => s > value + 0.001) : [...STEPS].reverse().find((s) => s < value - 0.001);
    if (next !== undefined) {
      set(next);
    }
  }

  if (wheelTarget) {
    wheelTarget.addEventListener(
      "wheel",
      (e) => {
        if (e.ctrlKey || e.metaKey) {
          e.preventDefault();
          step(e.deltaY < 0 ? 1 : -1);
        }
      },
      { passive: false },
    );
    window.addEventListener("keydown", (e) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) {
        return;
      }
      if (e.key === "=" || e.key === "+") {
        e.preventDefault();
        step(1);
      } else if (e.key === "-" || e.key === "_") {
        e.preventDefault();
        step(-1);
      } else if (e.key === "0") {
        e.preventDefault();
        set(1);
      }
    });
  }

  sync();
  const group = el("div", { class: "dv-zoom" }, [
    iconButton("minus", t("zoomOut"), () => step(-1)),
    label,
    iconButton("plus", t("zoomIn"), () => step(1)),
  ]);
  return {
    nodes: [group],
    get value() {
      return value;
    },
    set,
  };
}

/** Page number box with previous / next buttons. */
export function createPager(onGo: (page: number) => void, label: string): {
  node: HTMLElement;
  update(current: number, total: number): void;
} {
  let total = 0;
  let current = 1;
  const input = el("input", { class: "dv-input dv-page-input", title: label });
  input.type = "text";
  input.inputMode = "numeric";
  input.setAttribute("aria-label", label);
  const count = el("span", { class: "dv-label" });
  const go = (n: number) => {
    if (Number.isFinite(n) && n >= 1 && n <= total) {
      onGo(n);
    } else {
      input.value = String(current);
    }
  };
  input.addEventListener("change", () => go(parseInt(input.value, 10)));
  input.addEventListener("focus", () => input.select());
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      go(parseInt(input.value, 10));
    }
  });
  const node = el("div", { class: "dv-pager" }, [
    iconButton("left", t("prevPage"), () => go(current - 1)),
    input,
    count,
    iconButton("right", t("nextPage"), () => go(current + 1)),
  ]);
  return {
    node,
    update(c: number, n: number) {
      current = c;
      total = n;
      input.value = String(c);
      count.textContent = t("of", n);
    },
  };
}
