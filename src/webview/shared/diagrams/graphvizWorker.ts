// Web Worker: Graphviz layout off the main thread. Built as its own file (dist/webview/workers).
import { instance } from '@viz-js/viz';
import { layoutGraphviz } from './graphvizLayout';

export interface GraphvizRequest {
  id: number;
  source: string;
  dark: boolean;
}

export type GraphvizReply = { id: number; svg: string; background?: string } | { id: number; error: string };

const ready = instance();

self.onmessage = async (event: MessageEvent<GraphvizRequest>) => {
  const { id, source, dark } = event.data;
  let reply: GraphvizReply;
  try {
    reply = { id, ...layoutGraphviz(await ready, source, dark) };
  } catch (err) {
    reply = { id, error: err instanceof Error ? err.message : String(err) };
  }
  (self as unknown as Worker).postMessage(reply);
};
