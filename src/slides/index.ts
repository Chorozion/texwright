/**
 * Slides: a document laid out as a deck. See types.ts for the scene every output reads.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import { type Block, type Document, plainText } from "../ast.js";
import type { Brand } from "../brand.js";
import type { Diagnostics } from "../diagnostics.js";
import { createPdfWriter } from "../pdf/writer.js";
import { type RenderedPage, createRasterWriter } from "../raster/index.js";
import type { ImagePolicy } from "../write/assets.js";
import type { WriteContext } from "../write/html.js";
import { buildScene } from "./build.js";
import { checkScene } from "./check.js";
import { drawDeck, slideDest } from "./draw.js";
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

/**
 * The document without its speaker notes, for writers of running pages. Only a document that says
 * `slides:` (either way) has speaker notes; in any other, a div named notes is ordinary text and stays.
 */
export function withoutNotes(doc: Document): Document {
  if (doc.meta.extra?.slides === undefined) return doc;
  const strip = (blocks: Block[]): Block[] => {
    let changed = false;
    const out: Block[] = [];
    for (const b of blocks) {
      if (b.t !== "Div") out.push(b);
      else if (b.attr.classes?.includes("notes")) changed = true;
      else {
        const inner = strip(b.blocks);
        if (inner !== b.blocks) changed = true;
        out.push(inner === b.blocks ? b : { ...b, blocks: inner });
      }
    }
    return changed ? out : blocks;
  };
  const blocks = strip(doc.blocks);
  return blocks === doc.blocks ? doc : { ...doc, blocks };
}

/** Lays the document out as slides: content that does not fit is shrunk within the brand's limits, then continued. */
export function buildDeck(ctx: WriteContext, o: DeckOptions): DeckScene {
  return buildScene(ctx, o.images, o.brand);
}

/** Overflow, collisions, text too small and poor contrast, as SLD and A11Y diagnostics. */
export function checkDeck(scene: DeckScene, diagnostics: Diagnostics): void {
  checkScene(scene, diagnostics);
}

/** SOURCE_DATE_EPOCH fixes the date in the file, as for PDF pages. */
function buildDate(): Date {
  const epoch = Number(process.env.SOURCE_DATE_EPOCH);
  return Number.isFinite(epoch) && epoch > 0 ? new Date(epoch * 1000) : new Date();
}

/** The deck as a PDF, one page per slide. */
export function deckPdf(scene: DeckScene, ctx: WriteContext): Uint8Array {
  const writer = createPdfWriter();
  drawDeck(writer, scene, (b, reason) => ctx.diagnostics.add("IMG003", `The picture${b.alt ? ` "${b.alt.slice(0, 60)}"` : ""} cannot be shown in PDF: ${reason}`, b.pos, { hint: "Export it as PNG, JPEG or SVG" }));
  // Slides hang under the last section; a slide that continues another has no bookmark of its own.
  let deep = false;
  for (const s of scene.slides) {
    if (s.layout === "section") deep = true;
    if (s.title && !s.continued) writer.outline(s.title, s.layout === "section" || s.layout === "title" || !deep ? 1 : 2, slideDest(s.number));
  }
  const { meta } = ctx.doc;
  const subject = plainText(meta.subtitle).trim();
  writer.setInfo({
    ...(scene.title ? { title: scene.title } : {}),
    ...(scene.author ? { author: scene.author } : {}),
    ...(subject ? { subject } : {}),
    ...(meta.keywords?.length ? { keywords: meta.keywords.join(", ") } : {}),
    creator: "texwright",
    lang: scene.lang ?? "en",
    date: buildDate(),
  });
  const bytes = writer.finish();
  for (const w of writer.warnings ?? []) ctx.diagnostics.add("PDF003", w);
  return bytes;
}

/** The deck's slides as PNG images. */
export function deckPages(scene: DeckScene, _ctx: WriteContext, o: { dpi?: number; pages?: number[] }): { pages: RenderedPage[]; warnings: string[] } {
  const writer = createRasterWriter({ dpi: o.dpi, pages: o.pages });
  drawDeck(writer, scene);
  writer.finish();
  const count = scene.slides.length;
  const missing = [...new Set(o.pages ?? [])].filter((n) => !(Number.isInteger(n) && n >= 1 && n <= count)).sort((a, b) => a - b);
  return {
    pages: writer.pages.map((p) => ({ page: p.number, width: p.pixelWidth, height: p.pixelHeight, png: p.png() })),
    warnings: [...(missing.length ? [`no page ${missing.join(", ")}: the deck has ${count} slide${count === 1 ? "" : "s"}`] : []), ...writer.warnings],
  };
}
