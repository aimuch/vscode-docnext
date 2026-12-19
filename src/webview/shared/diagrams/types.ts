export interface DiagramOptions {
  dark: boolean;
  /** 0-based page of a multi-page source (draw.io pages, several @startuml blocks). */
  page?: number;
  /** URL that relative references inside the source (PlantUML `!include`) resolve against. */
  baseUrl?: string;
}

export interface RenderedDiagram {
  /** Sanitised SVG markup. */
  svg: string;
  /** Natural size in CSS pixels. */
  width: number;
  height: number;
  /** Page names; a single entry for one-page sources. */
  pages: string[];
  page: number;
  /** Solid backdrop the drawing needs to stay readable, if any. */
  background?: string;
}

/** What an engine returns before sanitising and measuring. */
export type EngineResult = Omit<RenderedDiagram, 'width' | 'height' | 'pages' | 'page'> &
  Partial<Pick<RenderedDiagram, 'pages' | 'page'>>;
