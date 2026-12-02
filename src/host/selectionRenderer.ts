// Floating selection renderer for VS Code's built-in text editors:
// 1. Selecting an escaped string (e.g. JSON-encoded prompt text with `\n`, `\"`, `### ...`)
//    automatically triggers a floating Hover popup rendering the unescaped Markdown,
//    with one-click "Copy rendered content" and "Open in preview panel" actions.
// 2. Also provides right-click / Command Palette actions (`docnext.openSelectionPreview`,
//    `docnext.copyRenderedSelection`) for any selected text.
import * as crypto from 'node:crypto';
import * as vscode from 'vscode';
import { looksLikeEscapedString, unescapeRichString } from '../common/escapedString';
import { t } from './webviewHtml';

interface CachedSelection {
  uri: string;
  raw: string;
  rendered: string;
}

const MAX_HOVER_CHARS = 12_000;

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function registerSelectionRenderer(): vscode.Disposable[] {
  let latest: CachedSelection | undefined;
  let lastAutoKey = '';
  let autoTimer: ReturnType<typeof setTimeout> | undefined;
  let previewPanel: vscode.WebviewPanel | undefined;
  let rendererPromise: Promise<import('./markdown/renderer').MarkdownRenderer> | undefined;

  const getRenderer = () => {
    rendererPromise ??= import('./markdown/renderer').then((m) => new m.MarkdownRenderer());
    return rendererPromise;
  };

  const resolveActiveSelection = (): CachedSelection | undefined => {
    const editor = vscode.window.activeTextEditor;
    if (editor && !editor.selection.isEmpty) {
      const raw = editor.document.getText(editor.selection);
      if (raw.trim()) {
        const decoded = unescapeRichString(raw);
        const rendered = decoded.text.trim();
        latest = { uri: editor.document.uri.toString(), raw, rendered };
        return latest;
      }
    }
    return latest;
  };

  const updatePreviewPanel = async (entry: CachedSelection) => {
    if (!previewPanel) return;
    const renderer = await getRenderer();
    if (!previewPanel) return;
    const { html } = renderer.render(entry.rendered);
    const nonce = crypto.randomBytes(16).toString('base64');
    const title = t('selectionRenderTitle');
    const copyRenderedLabel = t('copyRendered');
    const copyTextLabel = t('copyUnescaped');
    const copiedLabel = t('copied');
    const encodedPlain = JSON.stringify(entry.rendered).replace(/</g, '\\u003c');
    const encodedHtml = JSON.stringify(html).replace(/</g, '\\u003c');

    previewPanel.title = title;
    previewPanel.webview.html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; img-src https: data:;">
<style>
  :root { color-scheme: light dark; }
  body {
    margin: 0;
    font-family: var(--vscode-font-family, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif);
    font-size: 14px;
    line-height: 1.65;
    color: var(--vscode-editor-foreground, var(--vscode-foreground));
    background: var(--vscode-editor-background);
  }
  .bar {
    position: sticky; top: 0; z-index: 10;
    display: flex; align-items: center; gap: 8px;
    padding: 8px 16px;
    border-bottom: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.28));
    background: var(--vscode-editorWidget-background, var(--vscode-editor-background));
  }
  .bar-title { font-size: 12.5px; font-weight: 600; opacity: 0.9; }
  .spacer { flex: 1; }
  button {
    height: 26px; padding: 0 10px; border-radius: 4px; font: inherit; font-size: 12px; cursor: pointer;
    border: 1px solid var(--vscode-button-border, rgba(128,128,128,0.3));
    background: var(--vscode-button-secondaryBackground, rgba(128,128,128,0.16));
    color: var(--vscode-button-secondaryForeground, inherit);
  }
  button.primary {
    border-color: transparent;
    background: var(--vscode-button-background, #0078d4);
    color: var(--vscode-button-foreground, #fff);
  }
  button:hover { filter: brightness(1.08); }
  article {
    max-width: 820px; margin: 0 auto; padding: 18px 24px 48px;
    word-break: break-word;
  }
  article h1, article h2, article h3, article h4 { margin: 1.15em 0 0.5em; line-height: 1.35; }
  article h3 { font-size: 1.12em; border-bottom: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.2)); padding-bottom: 4px; }
  article ul, article ol { padding-left: 1.5em; margin: 0.45em 0; }
  article li { margin: 0.25em 0; }
  article code {
    font-family: var(--vscode-editor-font-family, ui-monospace, SFMono-Regular, Menlo, monospace);
    font-size: 0.9em; padding: 1px 5px; border-radius: 4px;
    background: var(--vscode-textCodeBlock-background, rgba(128,128,128,0.16));
  }
  article pre {
    padding: 12px 14px; border-radius: 6px; overflow: auto;
    background: var(--vscode-textCodeBlock-background, rgba(128,128,128,0.14));
  }
  article pre code { background: transparent; padding: 0; }
  article blockquote {
    margin: 0.6em 0; padding: 4px 12px;
    border-left: 3px solid var(--vscode-textLink-foreground, #0078d4);
    opacity: 0.9;
  }
  article table { border-collapse: collapse; margin: 0.8em 0; width: 100%; }
  article th, article td { border: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.3)); padding: 6px 10px; text-align: left; }
</style>
</head>
<body>
  <div class="bar">
    <span class="bar-title">${escapeHtml(title)}</span>
    <span class="spacer"></span>
    <button id="copyRich" class="primary" type="button">${escapeHtml(copyRenderedLabel)}</button>
    <button id="copyText" type="button">${escapeHtml(copyTextLabel)}</button>
  </div>
  <article id="content">${html}</article>
  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    const plain = ${encodedPlain};
    const html = ${encodedHtml};
    const copiedText = ${JSON.stringify(copiedLabel)};
    const flash = (btn, orig) => { btn.textContent = copiedText; setTimeout(() => { btn.textContent = orig; }, 1500); };
    document.getElementById('copyRich').addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      const orig = btn.textContent;
      try {
        if (typeof ClipboardItem !== 'undefined' && navigator.clipboard && navigator.clipboard.write) {
          await navigator.clipboard.write([
            new ClipboardItem({
              'text/html': new Blob([html], { type: 'text/html' }),
              'text/plain': new Blob([plain], { type: 'text/plain' }),
            }),
          ]);
          flash(btn, orig);
          return;
        }
      } catch {}
      vscode.postMessage({ type: 'copy', text: plain });
      flash(btn, orig);
    });
    document.getElementById('copyText').addEventListener('click', (e) => {
      const btn = e.currentTarget;
      const orig = btn.textContent;
      vscode.postMessage({ type: 'copy', text: plain });
      flash(btn, orig);
    });
  </script>
</body>
</html>`;
  };

  const openPanel = async () => {
    const entry = resolveActiveSelection();
    if (!entry) return;
    if (!previewPanel) {
      previewPanel = vscode.window.createWebviewPanel(
        'docnext.selectionPreview',
        t('selectionRenderTitle'),
        { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
        { enableScripts: true, retainContextWhenHidden: true },
      );
      previewPanel.webview.onDidReceiveMessage((msg: { type?: string; text?: string }) => {
        if (msg?.type === 'copy' && typeof msg.text === 'string') {
          void vscode.env.clipboard.writeText(msg.text).then(() => {
            vscode.window.setStatusBarMessage(`$(check) ${t('selectionCopied')}`, 3000);
          });
        }
      });
      previewPanel.onDidDispose(() => {
        previewPanel = undefined;
      });
    } else {
      previewPanel.reveal(vscode.ViewColumn.Beside, true);
    }
    await updatePreviewPanel(entry);
  };

  // Floating native Hover popup when hovering over (or auto-triggered on) a selected escaped string
  const hoverProvider = vscode.languages.registerHoverProvider('*', {
    provideHover(document, position) {
      const editor = vscode.window.activeTextEditor;
      if (!editor || editor.document.uri.toString() !== document.uri.toString() || editor.selection.isEmpty) {
        return undefined;
      }
      const sel = editor.selection;
      if (!sel.contains(position)) {
        return undefined;
      }
      const raw = document.getText(sel);
      if (!looksLikeEscapedString(raw)) {
        return undefined;
      }
      const decoded = unescapeRichString(raw);
      if (!decoded.decoded) {
        return undefined;
      }
      const rendered = decoded.text.trim();
      latest = { uri: document.uri.toString(), raw, rendered };

      const md = new vscode.MarkdownString(undefined, true);
      md.isTrusted = {
        enabledCommands: ['docnext.copyRenderedSelection', 'docnext.openSelectionPreview'],
      };
      md.appendMarkdown(
        `**${t('selectionRenderTitle')}** &nbsp;·&nbsp; ` +
          `[$(copy) ${t('copyRendered')}](command:docnext.copyRenderedSelection) &nbsp;·&nbsp; ` +
          `[$(open-preview) ${t('selectionOpenPanel')}](command:docnext.openSelectionPreview)\n\n---\n\n`,
      );
      if (rendered.length > MAX_HOVER_CHARS) {
        md.appendMarkdown(`${rendered.slice(0, MAX_HOVER_CHARS)}\n\n*… (${rendered.length.toLocaleString()} chars)*`);
      } else {
        md.appendMarkdown(rendered);
      }
      return new vscode.Hover(md, sel);
    },
  });

  // Auto-open the floating hover popup when the user highlights an escaped string with the mouse/keyboard
  const selectionListener = vscode.window.onDidChangeTextEditorSelection((e) => {
    clearTimeout(autoTimer);
    const sel = e.selections[0];
    if (!sel || sel.isEmpty) {
      lastAutoKey = '';
      return;
    }
    const raw = e.textEditor.document.getText(sel);
    if (!looksLikeEscapedString(raw)) {
      lastAutoKey = '';
      return;
    }
    const decoded = unescapeRichString(raw);
    if (!decoded.decoded) return;
    const entry: CachedSelection = {
      uri: e.textEditor.document.uri.toString(),
      raw,
      rendered: decoded.text.trim(),
    };
    latest = entry;

    if (previewPanel) {
      void updatePreviewPanel(entry);
    }

    const autoHover = vscode.workspace
      .getConfiguration('docnext')
      .get<boolean>('selectionPreview.autoHover', true);
    if (!autoHover) return;
    if (
      e.kind !== vscode.TextEditorSelectionChangeKind.Mouse &&
      e.kind !== vscode.TextEditorSelectionChangeKind.Keyboard
    ) {
      return;
    }

    const key = `${entry.uri}:${sel.start.line}:${sel.start.character}:${sel.end.line}:${sel.end.character}`;
    if (key === lastAutoKey) return;
    autoTimer = setTimeout(() => {
      const curEditor = vscode.window.activeTextEditor;
      if (!curEditor || curEditor.document.uri.toString() !== entry.uri || curEditor.selection.isEmpty) {
        return;
      }
      lastAutoKey = key;
      void vscode.commands.executeCommand('editor.action.showHover');
    }, 280);
  });

  const copyCmd = vscode.commands.registerCommand('docnext.copyRenderedSelection', async () => {
    const entry = resolveActiveSelection();
    if (!entry) return;
    await vscode.env.clipboard.writeText(entry.rendered);
    vscode.window.setStatusBarMessage(`$(check) ${t('selectionCopied')}`, 3000);
  });

  const openPanelCmd = vscode.commands.registerCommand('docnext.openSelectionPreview', () => openPanel());

  return [
    hoverProvider,
    selectionListener,
    copyCmd,
    openPanelCmd,
    new vscode.Disposable(() => {
      clearTimeout(autoTimer);
      previewPanel?.dispose();
    }),
  ];
}
