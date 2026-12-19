import { config } from '../api';

const loaded = new Map<string, Promise<void>>();

/** URL of a file shipped in dist/webview/vendor. */
export function vendorUrl(path: string): string {
  return new URL(`${config.assets}/vendor/${path}`, location.href).href;
}

/** Loads one of DocNext's own bundled classic scripts, once. */
export function loadVendorScript(path: string): Promise<void> {
  let pending = loaded.get(path);
  if (!pending) {
    pending = new Promise<void>((resolve, reject) => {
      const script = document.createElement('script');
      script.src = vendorUrl(path);
      script.onload = () => resolve();
      script.onerror = () => {
        loaded.delete(path);
        script.remove();
        reject(new Error(`Could not load ${path}`));
      };
      document.head.append(script);
    });
    loaded.set(path, pending);
  }
  return pending;
}
