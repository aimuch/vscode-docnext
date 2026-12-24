declare module '*.css';

declare module 'word-extractor' {
  interface ExtractedDocument {
    getBody(): string;
    getHeaders(options?: { includeFooters?: boolean }): string;
    getFootnotes(): string;
    getEndnotes(): string;
    getFooters(): string;
    getTextboxes(options?: { includeHeadersAndFooters?: boolean; includeBody?: boolean }): string;
  }
  export default class WordExtractor {
    extract(source: string | Buffer): Promise<ExtractedDocument>;
  }
}

declare module 'markdown-it-footnote' {
  const plugin: (md: unknown) => void;
  export default plugin;
}

// Internal CommonJS modules of ExcelJS used by the streaming xlsx reader.
declare module 'exceljs/lib/xlsx/defaultnumformats' {
  const formats: Record<number, { f?: string }>;
  export default formats;
}

declare module 'exceljs/lib/utils/shared-formula' {
  export function slideFormula(formula: string, fromCell: string, toCell: string): string;
}
