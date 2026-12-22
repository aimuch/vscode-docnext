// Quick actions (Ctrl/Cmd+Shift+K): one searchable list of everything the open viewer can do,
// in the manner of cmdk. Viewers contribute through providers; nothing is listed twice.
import { el, getState, setState, t } from './api';
import { emptyState } from './empty';
import { fuzzyScore } from './fuzzy';
import { icons } from './icons';
import { overlayStack } from './overlayStack';
import { splitShortcut } from './tooltip';

export interface PaletteCommand {
  /** Stable id, used for "recent". */
  id: string;
  label: string;
  group: string;
  /** SVG markup. */
  icon?: string;
  hint?: string;
  /** Extra words that find it. */
  keywords?: string;
  checked?: boolean;
  /** Listed only once something is typed (headings, pages…). */
  searchOnly?: boolean;
  run: () => void;
}

const OVERLAY_ID = 'quickActions';
const MAX_RESULTS = 60;
const MAX_RECENT = 4;
const isMac = /Mac|iPhone|iPad/i.test(navigator.platform);
export const PALETTE_KEYS = isMac ? '⇧⌘K' : 'Ctrl+Shift+K';

const providers = new Set<() => PaletteCommand[]>();
let root: HTMLElement | undefined;
let input: HTMLInputElement;
let list: HTMLElement;
let commands: PaletteCommand[] = [];
let shown: PaletteCommand[] = [];
let active = 0;
let opener: HTMLElement | undefined;

export function addPaletteProvider(provider: () => PaletteCommand[]): () => void {
  providers.add(provider);
  return () => providers.delete(provider);
}

const recentIds = (): string[] => getState<{ recentActions?: string[] }>()?.recentActions ?? [];

/** Everything the open view offers right now. */
export function paletteCommands(): PaletteCommand[] {
  return collect();
}

function collect(): PaletteCommand[] {
  const seen = new Set<string>();
  return [...providers]
    .flatMap((provider) => provider())
    .filter((c) => {
      const key = c.searchOnly ? c.id : c.label;
      if (!c.label || seen.has(key)) {
        return false;
      }
      seen.add(key);
      return true;
    });
}

function matches(query: string): { command: PaletteCommand; group: string }[] {
  if (!query) {
    const byId = new Map(commands.map((c) => [c.id, c]));
    const recent = recentIds().flatMap((id) => byId.get(id) ?? []);
    return [
      ...recent.map((command) => ({ command, group: t('paletteRecent') })),
      ...commands.filter((c) => !c.searchOnly && !recent.includes(c)).map((command) => ({ command, group: command.group })),
    ];
  }
  const scored = commands
    .map((command) => ({
      command,
      group: command.group,
      score: Math.max(fuzzyScore(command.label, query), 0.7 * fuzzyScore(`${command.group} ${command.label} ${command.keywords ?? ''}`, query)),
    }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_RESULTS);
  // Groups stay together, ordered by their best match.
  const order = [...new Set(scored.map((x) => x.group))];
  return scored.sort((a, b) => order.indexOf(a.group) - order.indexOf(b.group));
}

function setActive(index: number, scroll = true): void {
  const rows = list.querySelectorAll<HTMLElement>('.dv-pal-item');
  rows[active]?.setAttribute('aria-selected', 'false');
  active = rows.length ? (index + rows.length) % rows.length : 0;
  const row = rows[active];
  if (!row) {
    input.removeAttribute('aria-activedescendant');
    return;
  }
  row.setAttribute('aria-selected', 'true');
  input.setAttribute('aria-activedescendant', row.id);
  if (scroll) {
    if (active === 0) {
      list.scrollTop = 0;
    } else {
      row.scrollIntoView({ block: 'nearest' });
    }
  }
}

function render(): void {
  const found = matches(input.value.trim());
  shown = found.map((x) => x.command);
  const nodes: HTMLElement[] = [];
  let group = '';
  found.forEach(({ command, group: name }, i) => {
    if (name !== group) {
      group = name;
      nodes.push(el('div', { class: 'dv-pal-group', text: name }));
    }
    const icon = el('span', { class: 'dv-pal-icon' });
    icon.innerHTML = command.icon ?? '';
    const { label, keys } = splitShortcut(command.label);
    const row = el('div', { class: 'dv-pal-item' }, [icon, el('span', { class: 'dv-pal-label', text: label })]);
    row.id = `dv-pal-${i}`;
    row.setAttribute('role', 'option');
    row.setAttribute('aria-selected', 'false');
    if (command.hint) {
      row.append(el('span', { class: 'dv-pal-hint', text: command.hint }));
    }
    if (keys) {
      row.append(el('kbd', { class: 'dv-kbd', text: keys }));
    }
    if (command.checked) {
      const check = el('span', { class: 'dv-pal-check' });
      check.innerHTML = icons.check;
      row.append(check);
    }
    // Only a moving pointer takes over the selection; a list scrolling under it does not.
    row.addEventListener('pointermove', () => active !== i && setActive(i, false));
    row.addEventListener('click', () => choose(i));
    nodes.push(row);
  });
  list.replaceChildren(...(nodes.length ? nodes : [emptyState({ icon: 'searchX', title: t('paletteEmpty'), className: 'dv-pal-empty' })]));
  active = 0;
  setActive(0);
}

function choose(index: number): void {
  const command = shown[index];
  if (!command) {
    return;
  }
  closePalette();
  opener?.focus({ preventScroll: true });
  if (!command.searchOnly) {
    const recent = [command.id, ...recentIds().filter((id) => id !== command.id)].slice(0, MAX_RECENT);
    setState({ ...(getState<Record<string, unknown>>() ?? {}), recentActions: recent });
  }
  command.run();
}

function build(): HTMLElement {
  input = el('input', { class: 'dv-pal-input' });
  input.type = 'text';
  input.placeholder = t('palettePlaceholder');
  input.spellcheck = false;
  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-expanded', 'true');
  input.setAttribute('aria-controls', 'dv-pal-list');
  input.setAttribute('aria-label', t('quickActions'));
  list = el('div', { class: 'dv-pal-list' });
  list.id = 'dv-pal-list';
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', t('quickActions'));

  const searchIcon = el('span', { class: 'dv-pal-search' });
  searchIcon.innerHTML = icons.search;
  const key = (keys: string, label: string) => el('span', {}, [el('kbd', { class: 'dv-kbd', text: keys }), label]);
  const panel = el('div', { class: 'dv-pal' }, [
    el('div', { class: 'dv-pal-head' }, [searchIcon, input]),
    list,
    el('div', { class: 'dv-pal-foot' }, [key('↑↓', t('paletteMove')), key('↵', t('paletteRun')), key('Esc', t('close'))]),
  ]);
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-modal', 'true');
  panel.setAttribute('aria-label', t('quickActions'));
  const node = el('div', { class: 'dv-pal-backdrop' }, [panel]);
  node.hidden = true;
  node.addEventListener('mousedown', (e) => {
    if (e.target === node) {
      closePalette();
    } else if (e.target !== input) {
      // Typing keeps working after a click anywhere in the panel.
      e.preventDefault();
    }
  });
  input.addEventListener('input', render);
  input.addEventListener('keydown', (e) => {
    if (e.isComposing) {
      return;
    }
    const page = 8;
    const move = { ArrowDown: 1, ArrowUp: -1, PageDown: page, PageUp: -page }[e.key];
    if (move) {
      e.preventDefault();
      const next = Math.abs(move) === 1 ? active + move : Math.max(0, Math.min(shown.length - 1, active + move));
      setActive(next);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      choose(active);
    } else if (e.key === 'Tab') {
      e.preventDefault();
    }
    // Viewer shortcuts must not react to what is typed here.
    if (e.key !== 'Escape') {
      e.stopPropagation();
    }
  });
  return node;
}

export function openPalette(): void {
  if (root && !root.hidden) {
    return;
  }
  root ??= build();
  if (!root.isConnected) {
    document.body.append(root);
  }
  opener = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
  commands = collect();
  input.value = '';
  root.hidden = false;
  render();
  input.focus();
  overlayStack.push({
    id: OVERLAY_ID,
    isOpen: () => Boolean(root && !root.hidden),
    close: closePalette,
    restoreFocus: () => opener,
  });
}

export function closePalette(): void {
  if (root && !root.hidden) {
    root.hidden = true;
    input.blur();
    overlayStack.remove(OVERLAY_ID);
  }
}

let keyInstalled = false;

export function installPaletteShortcut(): void {
  if (keyInstalled) {
    return;
  }
  keyInstalled = true;
  window.addEventListener(
    'keydown',
    (e) => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && e.code === 'KeyK') {
        e.preventDefault();
        e.stopPropagation();
        if (root && !root.hidden) {
          closePalette();
        } else {
          openPalette();
        }
      }
    },
    true,
  );
}
