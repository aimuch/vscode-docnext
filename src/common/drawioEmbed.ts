// Reads the editable diagram that draw.io stores inside its SVG and PNG exports. Pure module.
import { decompressSync, strFromU8 } from 'fflate';

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const MAX_INFLATED = 64 * 1024 * 1024;

function looksLikeDrawio(xml: string): boolean {
  return /^\s*(?:<\?xml[^>]*>\s*)?<(?:mxfile|mxGraphModel)\b/.test(xml);
}

function decodeXmlEntities(text: string): string {
  return text.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(lt|gt|quot|apos|amp));/gi, (whole, hex, dec, name) => {
    if (name) {
      return { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' }[(name as string).toLowerCase()]!;
    }
    const code = hex ? parseInt(hex, 16) : parseInt(dec, 10);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

/** draw.io percent-encodes the XML it puts into PNG text chunks. */
function fromChunkText(text: string): string | undefined {
  if (looksLikeDrawio(text)) {
    return text;
  }
  try {
    const decoded = decodeURIComponent(text);
    return looksLikeDrawio(decoded) ? decoded : undefined;
  } catch {
    return undefined;
  }
}

export function drawioFromSvg(svg: string): string | undefined {
  const root = /<svg\b(?:[^>"']|"[^"]*"|'[^']*')*>/i.exec(svg)?.[0];
  const match = root && /\scontent\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(root);
  if (!match) {
    return undefined;
  }
  const xml = decodeXmlEntities(match[1] ?? match[2]);
  return looksLikeDrawio(xml) ? xml : undefined;
}

function inflate(bytes: Uint8Array): Uint8Array | undefined {
  try {
    const out = decompressSync(bytes);
    return out.length <= MAX_INFLATED ? out : undefined;
  } catch {
    return undefined;
  }
}

export function drawioFromPng(bytes: Uint8Array): string | undefined {
  if (bytes.length < 8 || PNG_SIGNATURE.some((b, i) => bytes[i] !== b)) {
    return undefined;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let at = 8; at + 12 <= bytes.length; ) {
    const length = view.getUint32(at);
    const type = strFromU8(bytes.subarray(at + 4, at + 8), true);
    const data = bytes.subarray(at + 8, at + 8 + length);
    if (data.length !== length || type === 'IEND') {
      return undefined;
    }
    if (type === 'tEXt' || type === 'zTXt' || type === 'iTXt') {
      const keyEnd = data.indexOf(0);
      const key = strFromU8(data.subarray(0, Math.max(0, keyEnd)), true);
      if (key === 'mxfile' || key === 'mxGraphModel') {
        let body: Uint8Array | undefined = data.subarray(keyEnd + 1);
        if (type === 'zTXt') {
          body = inflate(body.subarray(1));
        } else if (type === 'iTXt') {
          const compressed = body[0] === 1;
          const langEnd = body.indexOf(0, 2);
          body = body.subarray(body.indexOf(0, langEnd + 1) + 1);
          body = compressed ? inflate(body) : body;
        }
        const xml = body && fromChunkText(strFromU8(body));
        if (xml) {
          return xml;
        }
      }
    }
    at += 12 + length;
  }
  return undefined;
}

/** The embedded diagram of a draw.io SVG/PNG export, or undefined for an ordinary image. */
export function drawioFromImage(path: string, bytes: Uint8Array): string | undefined {
  return /\.svg$/i.test(path) ? drawioFromSvg(strFromU8(bytes)) : drawioFromPng(bytes);
}
