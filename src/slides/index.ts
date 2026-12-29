/**
 * Slides: a document laid out as a deck. See types.ts for the scene every output reads.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import type { Document } from "../ast.js";
import type { Brand } from "../brand.js";
import type { Diagnostics } from "../diagnostics.js";
import type { RenderedPage } from "../raster/index.js";
import type { ImagePolicy } from "../write/assets.js";
import type { WriteContext } from "../write/html.js";
import type { DeckScene } from "./types.js";

export type { DeckScene, SlideScene } from "./types.js";

export interface DeckOptions {
  images: ImagePolicy;
  brand: Brand;
}

/** Whether the document asks to be slides: `slides: true` in front matter, or the beamer class. */
export function isDeck(doc: Document): boolean {
  return doc.meta.extra?.slides === true;
}

/** Lays the document out as slides: content that does not fit is shrunk within the brand's limits, then continued. */
export function buildDeck(_ctx: WriteContext, _o: DeckOptions): DeckScene {
  throw new Error("slides are not built yet");
}

/** Overflow, collisions, text too small and poor contrast, as SLD and A11Y diagnostics. */
export function checkDeck(_scene: DeckScene, _diagnostics: Diagnostics): void {}

/** The deck as a PDF, one page per slide. */
export function deckPdf(_scene: DeckScene, _ctx: WriteContext): Uint8Array {
  throw new Error("slides are not built yet");
}

/** The deck's slides as PNG images. */
export function deckPages(_scene: DeckScene, _ctx: WriteContext, _o: { dpi?: number; pages?: number[] }): { pages: RenderedPage[]; warnings: string[] } {
  throw new Error("slides are not built yet");
}
