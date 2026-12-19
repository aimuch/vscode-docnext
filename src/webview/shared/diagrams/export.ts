// Saving a rendered diagram as a standalone SVG or a 2× PNG.
import { post } from '../api';

/** Chromium refuses canvases beyond these limits; larger diagrams are scaled down to fit. */
const MAX_SIDE = 16_000;
const MAX_AREA = 200_000_000;

export function standaloneSvg(node: SVGSVGElement, width: number, height: number, background?: string): string {
  const clone = node.cloneNode(true) as SVGSVGElement;
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  clone.setAttribute('width', String(Math.ceil(width)));
  clone.setAttribute('height', String(Math.ceil(height)));
  clone.style.removeProperty('max-width');
  if (background) {
    clone.style.backgroundColor = background;
  }
  return new XMLSerializer().serializeToString(clone);
}

export function saveSvg(markup: string): void {
  post({ type: 'saveTextExport', ext: 'svg', suffix: '-diagram', content: markup });
}

export async function savePng(markup: string, width: number, height: number, background: string): Promise<void> {
  const img = new Image();
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error('SVG rasterisation failed'));
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(markup)}`;
  });
  const scale = Math.min(2, MAX_SIDE / width, MAX_SIDE / height, Math.sqrt(MAX_AREA / (width * height)));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('PNG encode failed'))), 'image/png');
  });
  post({ type: 'saveBytesExport', ext: 'png', suffix: '-diagram', bytes: new Uint8Array(await blob.arrayBuffer()) });
}
