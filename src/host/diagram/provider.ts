// Diagram files (draw.io, Excalidraw, PlantUML, Graphviz, Mermaid). The host only hands the
// text over and watches for changes; drawing happens in the webview with bundled engines.
import * as vscode from 'vscode';
import { diagramKindForFile } from '../../common/diagrams';
import type { HostMessage, WebviewMessage } from '../../common/protocol';
import { configureWebview, debounce, handleCommonMessage, onWebviewMessage, parentUri } from '../webviewHtml';

/** Files a diagram or a Markdown document can pull in; a change re-renders whoever shows them. */
export const DIAGRAM_FILES_GLOB =
  '**/*.{drawio,dio,excalidraw,puml,plantuml,pu,iuml,wsd,dot,gv,mmd,mermaid,drawio.svg,drawio.png,dio.svg,dio.png}';

export class DiagramPreviewProvider implements vscode.CustomTextEditorProvider {
  /** Same viewer twice: draw.io/Excalidraw open in it by default, text DSLs only on request. */
  static readonly viewTypes = ['docnext.diagram', 'docnext.diagramText'];

  constructor(private readonly context: vscode.ExtensionContext) {}

  resolveCustomTextEditor(document: vscode.TextDocument, panel: vscode.WebviewPanel): void {
    const post = (message: HostMessage) => void panel.webview.postMessage(message);
    const key = document.uri.toString();
    const name = document.uri.path.slice(document.uri.path.lastIndexOf('/') + 1);
    const kind = diagramKindForFile(name) ?? 'drawio';
    const send = () => post({ type: 'diagram', kind, source: document.getText() });
    const sendSoon = debounce(send, 150);

    const disposables: vscode.Disposable[] = [
      vscode.workspace.onDidChangeTextDocument((e) => {
        if (e.document.uri.toString() === key && e.contentChanges.length) {
          sendSoon();
        }
      }),
      onWebviewMessage(panel.webview, (message: WebviewMessage) => {
        handleCommonMessage(panel.webview, document.uri, 'diagram', message);
        if (message.type === 'ready') {
          send();
        }
      }),
    ];
    if (kind === 'plantuml') {
      // `!include`d files.
      const watcher = vscode.workspace.createFileSystemWatcher(
        new vscode.RelativePattern(parentUri(document.uri), DIAGRAM_FILES_GLOB),
      );
      const refresh = debounce((uri: vscode.Uri) => {
        if (uri.toString() !== key) {
          post({ type: 'diagramFiles' });
        }
      }, 150);
      disposables.push(watcher, watcher.onDidChange(refresh), watcher.onDidCreate(refresh));
    }
    panel.onDidDispose(() => disposables.forEach((d) => d.dispose()));
    configureWebview(panel, this.context.extensionUri, 'diagram', {
      documentUri: document.uri,
      allowLocalFiles: true,
      tracksSource: true,
    });
  }
}
