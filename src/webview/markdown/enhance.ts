// Reading aids for the Markdown preview: code block tools, heading links, link previews,
// the current-section breadcrumb and a back-to-top button. All of it is UI chrome: export,
// find and slides leave it out (see CHROME).
import { el, t } from '../shared/api';
import { icons } from '../shared/icons';
import { showToast } from '../shared/toast';

/** Elements added here; removed from exports and slides, skipped by find. */
export const CHROME = '.md-code-tools, .md-anchor';

const LANGUAGES: Record<string, string> = {
  js: 'JavaScript',
  javascript: 'JavaScript',
  ts: 'TypeScript',
  typescript: 'TypeScript',
  tsx: 'TSX',
  jsx: 'JSX',
  py: 'Python',
  python: 'Python',
  sh: 'Shell',
  bash: 'Bash',
  zsh: 'Zsh',
  shell: 'Shell',
  json: 'JSON',
  yaml: 'YAML',
  yml: 'YAML',
  md: 'Markdown',
  markdown: 'Markdown',
  html: 'HTML',
  css: 'CSS',
  sql: 'SQL',
  go: 'Go',
  rs: 'Rust',
  rust: 'Rust',
  java: 'Java',
  kt: 'Kotlin',
  cs: 'C#',
  cpp: 'C++',
  c: 'C',
  rb: 'Ruby',
  php: 'PHP',
  swift: 'Swift',
  xml: 'XML',
  diff: 'Diff',
  toml: 'TOML',
  ini: 'INI',
  dockerfile: 'Dockerfile',
};

export function languageName(code: Element | null): string {
  const lang = /(?:^|\s)language-([\w#+-]+)/.exec(code?.className ?? '')?.[1];
  return lang ? (LANGUAGES[lang.toLowerCase()] ?? lang) : '';
}

/** Copies text; falls back to the older selection-based copy, and says so when both fail. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = el('textarea', { class: 'dv-sr-only' });
    area.value = text;
    document.body.append(area);
    area.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    area.remove();
    if (!ok) {
      showToast(t('copyFailed'), { kind: 'error' });
    }
    return ok;
  }
}

/** Language label and copy button on every code block. Re-run after each render. */
export function decorateCodeBlocks(article: HTMLElement): void {
  for (const pre of article.querySelectorAll<HTMLElement>('pre:not(.md-frontmatter)')) {
    if (pre.closest('.md-diagram') || pre.querySelector(':scope > .md-code-tools')) {
      continue;
    }
    const name = languageName(pre.querySelector('code'));
    const copy = el('button', { class: 'md-copy', title: t('copyCode') });
    copy.type = 'button';
    copy.innerHTML = icons.copy;
    copy.addEventListener('click', () => {
      void copyText(pre.querySelector('code')?.textContent ?? '').then((ok) => {
        if (!ok) {
          return;
        }
        copy.innerHTML = icons.check;
        copy.classList.add('md-copied');
        copy.title = t('copied');
        setTimeout(() => {
          copy.innerHTML = icons.copy;
          copy.classList.remove('md-copied');
          copy.title = t('copyCode');
        }, 1600);
      });
    });
    const tools = el('div', { class: 'md-code-tools' }, name ? [el('span', { class: 'md-code-lang', text: name }), copy] : [copy]);
    pre.append(tools);
  }
}

/** A "#" next to each heading that copies a Markdown link to it. */
export function decorateHeadings(article: HTMLElement): void {
  for (const heading of article.querySelectorAll<HTMLElement>('h1[id], h2[id], h3[id], h4[id], h5[id], h6[id]')) {
    if (heading.querySelector(':scope > .md-anchor') || heading.closest('.md-diagram, .footnotes')) {
      continue;
    }
    const anchor = el('button', { class: 'md-anchor', title: t('copyHeadingLink') });
    anchor.type = 'button';
    anchor.innerHTML = icons.hash;
    anchor.addEventListener('click', (e) => {
      e.stopPropagation();
      const text = headingText(heading);
      void copyText(`[${text}](#${encodeURIComponent(heading.id)})`).then((ok) => {
        if (ok) {
          showToast(t('headingLinkCopied', text), { kind: 'success', duration: 2200 });
        }
      });
    });
    // A double click on the heading edits it; the link button must not start that.
    anchor.addEventListener('dblclick', (e) => e.stopPropagation());
    heading.append(anchor);
  }
}

export function headingText(heading: Element): string {
  const copy = heading.cloneNode(true) as Element;
  copy.querySelectorAll(CHROME).forEach((n) => n.remove());
  return copy.textContent?.trim() ?? '';
}

/** Removes the chrome from a copy of the article (export, slides). */
export function stripChrome(root: Element): void {
  root.querySelectorAll(CHROME).forEach((n) => n.remove());
}

// ---------------------------------------------------------------- link previews

const OPEN_DELAY = 380;
const CLOSE_DELAY = 160;
const MAX_TEXT = 320;

function summary(nodes: Element[]): string {
  let text = '';
  for (const node of nodes) {
    const copy = node.cloneNode(true) as Element;
    copy.querySelectorAll(`${CHROME}, .footnote-backref, .md-diagram, script, style`).forEach((n) => n.remove());
    text += `${copy.textContent?.trim() ?? ''} `;
    if (text.length > MAX_TEXT) {
      break;
    }
  }
  text = text.replace(/\s+/g, ' ').trim();
  return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT).trimEnd()}…` : text;
}

/** The blocks after a heading, up to the next heading of the same or a higher level. */
function sectionBody(heading: Element): Element[] {
  const level = Number(heading.tagName[1]);
  const out: Element[] = [];
  for (let n = heading.nextElementSibling; n && out.length < 4; n = n.nextElementSibling) {
    const m = /^H([1-6])$/.exec(n.tagName);
    if (m && Number(m[1]) <= level) {
      break;
    }
    if (!m) {
      out.push(n);
    }
  }
  return out;
}

interface Preview {
  icon: string;
  title: string;
  text?: string;
  hint: string;
}

function describe(link: HTMLAnchorElement, article: HTMLElement): Preview | undefined {
  const href = link.getAttribute('href') ?? '';
  if (href.startsWith('#')) {
    let id = href.slice(1);
    try {
      id = decodeURIComponent(id);
    } catch {
      // keep as-is
    }
    const target = article.querySelector(`[id="${CSS.escape(id)}"]`);
    if (!target) {
      return undefined;
    }
    if (/^fn\d+/.test(id) || target.closest('.footnotes')) {
      return { icon: icons.notes, title: t('footnote'), text: summary([target]), hint: t('linkJump') };
    }
    if (/^fnref/.test(id)) {
      return undefined;
    }
    if (/^H[1-6]$/.test(target.tagName)) {
      return { icon: icons.hash, title: headingText(target), text: summary(sectionBody(target)), hint: t('linkJump') };
    }
    return { icon: icons.right, title: summary([target]).slice(0, 80), hint: t('linkJump') };
  }
  if (/^(https?:|mailto:)/i.test(href)) {
    return { icon: icons.external, title: link.textContent?.trim() || href, text: href, hint: t('linkOpenBrowser') };
  }
  if (href) {
    return { icon: icons.fileText, title: decodeURIComponentSafe(href.split('#')[0]), hint: t('linkOpenFile') };
  }
  return undefined;
}

function decodeURIComponentSafe(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/** Hover or focus a link to see where it goes (shadcn/ui "Hover Card" pattern). */
export function attachLinkPreviews(article: HTMLElement): void {
  const card = el('div', { class: 'dv-hovercard' });
  card.setAttribute('role', 'tooltip');
  card.id = 'md-link-preview';
  card.hidden = true;
  document.body.append(card);
  let anchor: HTMLAnchorElement | undefined;
  let openTimer: ReturnType<typeof setTimeout> | undefined;
  let closeTimer: ReturnType<typeof setTimeout> | undefined;

  const hide = () => {
    clearTimeout(openTimer);
    clearTimeout(closeTimer);
    card.hidden = true;
    anchor?.removeAttribute('aria-describedby');
    anchor = undefined;
  };

  const show = (link: HTMLAnchorElement) => {
    const info = describe(link, article);
    if (!info) {
      return;
    }
    const head = el('div', { class: 'dv-hovercard-head' });
    const icon = el('span', { class: 'dv-hovercard-icon' });
    icon.innerHTML = info.icon;
    head.append(icon, el('span', { class: 'dv-hovercard-title', text: info.title }));
    card.replaceChildren(head);
    if (info.text) {
      card.append(el('div', { class: 'dv-hovercard-text', text: info.text }));
    }
    card.append(el('div', { class: 'dv-hovercard-hint', text: info.hint }));
    card.hidden = false;
    link.setAttribute('aria-describedby', card.id);
    const r = link.getBoundingClientRect();
    const w = card.offsetWidth;
    const h = card.offsetHeight;
    const below = r.bottom + 8 + h <= window.innerHeight - 8;
    card.dataset.side = below ? 'bottom' : 'top';
    card.style.left = `${Math.round(Math.max(8, Math.min(window.innerWidth - w - 8, r.left)))}px`;
    card.style.top = `${Math.round(below ? r.bottom + 8 : r.top - 8 - h)}px`;
  };

  const enter = (link: HTMLAnchorElement, wait: number) => {
    clearTimeout(closeTimer);
    if (link === anchor) {
      return;
    }
    hide();
    anchor = link;
    openTimer = setTimeout(() => anchor === link && link.isConnected && show(link), wait);
  };
  const leave = () => {
    clearTimeout(openTimer);
    closeTimer = setTimeout(hide, CLOSE_DELAY);
  };
  const linkOf = (target: EventTarget | null) =>
    target instanceof Element ? target.closest<HTMLAnchorElement>('a[href]') : null;

  article.addEventListener('pointerover', (e) => {
    const link = linkOf(e.target);
    if (link && e.pointerType !== 'touch') {
      enter(link, OPEN_DELAY);
    }
  });
  article.addEventListener('pointerout', (e) => {
    if (anchor && linkOf(e.target) === anchor && !anchor.contains(e.relatedTarget as Node | null)) {
      leave();
    }
  });
  article.addEventListener('focusin', (e) => {
    const link = linkOf(e.target);
    if (link && (e.target as Element).matches(':focus-visible')) {
      enter(link, 0);
    }
  });
  article.addEventListener('focusout', hide);
  card.addEventListener('pointerenter', () => clearTimeout(closeTimer));
  card.addEventListener('pointerleave', leave);
  window.addEventListener('keydown', (e) => e.key === 'Escape' && !card.hidden && hide(), true);
  window.addEventListener('pointerdown', (e) => !card.contains(e.target as Node) && hide(), true);
  window.addEventListener('wheel', hide, { passive: true });
}

// ---------------------------------------------------------------- breadcrumb

export interface Crumb {
  id: string;
  level: number;
  text: string;
}

/** The chain of headings that contains `activeId`, outermost first. */
export function headingPath(toc: Crumb[], activeId: string | undefined): Crumb[] {
  const index = toc.findIndex((h) => h.id === activeId);
  if (index < 0) {
    return [];
  }
  const path = [toc[index]];
  for (let i = index - 1; i >= 0 && path[0].level > Math.min(...toc.map((h) => h.level)); i--) {
    if (toc[i].level < path[0].level) {
      path.unshift(toc[i]);
    }
  }
  return path;
}

/** Where the reader is, in the status bar; each part jumps to its heading. */
export function createBreadcrumb(onJump: (id: string) => void): {
  node: HTMLElement;
  update(path: Crumb[]): void;
} {
  const list = el('ol', { class: 'dv-crumbs-list' });
  const node = el('nav', { class: 'dv-crumbs' }, [list]);
  node.setAttribute('aria-label', t('breadcrumb'));
  let last = '';
  return {
    node,
    update(path) {
      const key = path.map((c) => c.id).join('\u0000');
      if (key === last) {
        return;
      }
      last = key;
      node.hidden = !path.length;
      // Deep paths keep the outermost and the last two levels.
      const shown: (Crumb | undefined)[] = path.length > 3 ? [path[0], undefined, ...path.slice(-2)] : path;
      list.replaceChildren(
        ...shown.map((crumb, i) => {
          const item = el('li', { class: 'dv-crumb' });
          if (!crumb) {
            item.append(el('span', { class: 'dv-crumb-more', text: '…' }));
            item.title = path
              .slice(1, -2)
              .map((c) => c.text)
              .join(' › ');
            return item;
          }
          const button = el('button', { class: 'dv-crumb-link', text: crumb.text, title: crumb.text });
          button.type = 'button';
          if (i === shown.length - 1) {
            button.setAttribute('aria-current', 'location');
          }
          button.addEventListener('click', () => onJump(crumb.id));
          item.append(button);
          return item;
        }),
      );
    },
  };
}

// ---------------------------------------------------------------- back to top

export function createBackToTop(scroller: HTMLElement): HTMLButtonElement {
  const button = el('button', { class: 'dv-to-top', title: t('backToTop') });
  button.type = 'button';
  button.innerHTML = icons.arrowUp;
  button.hidden = true;
  button.addEventListener('click', () => {
    const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
    scroller.scrollTo({ top: 0, behavior: calm ? 'auto' : 'smooth' });
    scroller.focus({ preventScroll: true });
  });
  let frame = 0;
  scroller.addEventListener(
    'scroll',
    () => {
      frame ||= requestAnimationFrame(() => {
        frame = 0;
        button.hidden = scroller.scrollTop < scroller.clientHeight * 1.5;
      });
    },
    { passive: true },
  );
  return button;
}

