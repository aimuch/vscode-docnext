// Diagram files can come from anyone: keep only drawing markup, no scripts, forms or frames.
import DOMPurify from 'dompurify';

const FORBID_TAGS = ['form', 'input', 'textarea', 'select', 'button', 'audio', 'video', 'dialog'];

export function sanitizeSvg(svg: string): string {
  return DOMPurify.sanitize(svg.slice(Math.max(0, svg.indexOf('<svg'))), {
    USE_PROFILES: { svg: true, svgFilters: true, html: true },
    ADD_TAGS: ['foreignObject', 'use'],
    ADD_ATTR: ['dominant-baseline', 'target', 'xml:space'],
    HTML_INTEGRATION_POINTS: { foreignobject: true },
    FORBID_TAGS,
  });
}

/** An HTML label; parsed in a detached document, so nothing in it loads or runs. */
export function sanitizeLabel(html: string): string {
  return DOMPurify.sanitize(html, { USE_PROFILES: { html: true, svg: true }, FORBID_TAGS });
}
