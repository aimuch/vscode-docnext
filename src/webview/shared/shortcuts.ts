// Keyboard shortcuts sheet (press "?"): what can be done from the keyboard in this view.
// Built from the same commands as quick actions, so it never falls out of date.
import { config, el, t } from './api';
import { openAccessibleModal } from './modal';
import { PALETTE_KEYS, paletteCommands } from './palette';
import { splitShortcut } from './tooltip';

const isMac = /Mac|iPhone|iPad/i.test(navigator.platform);
const mod = isMac ? '⌘' : 'Ctrl';

/** "Ctrl+Shift+K" → ["Ctrl", "Shift", "K"]; "⇧⌘K" → ["⇧", "⌘", "K"]. */
export function keyParts(keys: string): string[] {
  if (keys.includes('+') && keys.length > 1) {
    return keys
      .split(/\s*\+\s*/)
      .filter(Boolean)
      .map((k) => (k === 'Cmd' ? '⌘' : k));
  }
  // Glyph modifiers are written together ("⇧⌘K"); key names stay whole ("F5", "Esc").
  return keys.replace(/\s+/g, '').match(/[⇧⌘⌥⌃]|[^⇧⌘⌥⌃]+/g) ?? [];
}

function keysNode(keys: string): HTMLElement {
  return el(
    'span',
    { class: 'dv-kbd-group' },
    keyParts(keys).map((k) => el('kbd', { class: 'dv-kbd', text: k })),
  );
}

/** Zooming and finding are offered by most views; list them where they exist. */
function generalShortcuts(): [string, string][] {
  const rows: [string, string][] = [
    [t('quickActions'), PALETTE_KEYS],
    [t('shortcuts'), '?'],
  ];
  if (document.querySelector('.dv-find-bar, .dv-find-toggle, .dv-find-box')) {
    rows.push([t('find'), `${mod}+F`]);
  }
  if (document.querySelector('.dv-zoom')) {
    rows.push([t('zoomIn'), `${mod}+=`], [t('zoomOut'), `${mod}+-`], [t('zoomReset'), `${mod}+0`]);
  }
  rows.push([t('close'), 'Esc']);
  return rows;
}

/** Same shortcut, however it is written ("Ctrl+F", "⌘+F", "Cmd+F"). */
function keyId(keys: string): string {
  return keyParts(keys)
    .map((k) => k.toLowerCase().replace(/^(ctrl|cmd|⌘|control|ctrl\/cmd|cmd\/ctrl)$/, 'mod'))
    .sort()
    .join('+');
}

export function openShortcuts(): void {
  const groups = new Map<string, [string, string][]>([[t('shortcutsGeneral'), generalShortcuts()]]);
  const seen = new Set(groups.get(t('shortcutsGeneral'))!.map(([, keys]) => keyId(keys)));
  for (const command of paletteCommands()) {
    const { label, keys } = splitShortcut(command.label);
    if (!keys || seen.has(keyId(keys))) {
      continue;
    }
    seen.add(keyId(keys));
    const group = groups.get(command.group) ?? [];
    group.push([label, keys]);
    groups.set(command.group, group);
  }
  const body = el(
    'div',
    { class: 'dv-shortcuts' },
    [...groups].map(([name, rows]) =>
      el('section', { class: 'dv-shortcuts-group' }, [
        el('h3', { class: 'dv-shortcuts-title', text: name }),
        ...rows.map(([label, keys]) => el('div', { class: 'dv-shortcuts-row' }, [el('span', { text: label }), keysNode(keys)])),
      ]),
    ),
  );
  openAccessibleModal({
    id: 'shortcuts',
    title: t('shortcuts'),
    width: 'min(560px, 94vw)',
    body: [body],
  });
}

let installed = false;

/** "?" opens the sheet, except while typing. */
export function installShortcutsKey(): void {
  if (installed || config.kind === undefined) {
    return;
  }
  installed = true;
  window.addEventListener('keydown', (e) => {
    const target = e.target as HTMLElement | null;
    const typing =
      target?.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target?.tagName ?? '') || e.isComposing;
    if (e.key === '?' && !typing && !e.ctrlKey && !e.metaKey && !e.altKey && !document.querySelector('.dv-modal-backdrop')) {
      e.preventDefault();
      openShortcuts();
    }
  });
}
