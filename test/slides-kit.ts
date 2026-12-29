/**
 * What the slide tests share: a brand measured with the bundled faces only, so lines come out the
 * same on machines with different fonts, and a document taken through the pipeline to its scene.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import type { Document } from "../src/ast.js";
import { type Brand, DEFAULT_BRAND } from "../src/brand.js";
import { type Diagnostic, Diagnostics } from "../src/diagnostics.js";
import { bundledFont } from "../src/font/index.js";
import { memoryContext } from "../src/parse/context.js";
import { parseLatex } from "../src/parse/latex.js";
import { parseMarkdown } from "../src/parse/markdown.js";
import { buildDeck, checkDeck } from "../src/slides/index.js";
import type { DeckScene, SlideBox, SlideScene, TextBox } from "../src/slides/types.js";
import { processCitations } from "../src/transform/citations.js";
import { renderDocumentDiagrams } from "../src/transform/diagrams.js";
import { numberDocument } from "../src/transform/numbering.js";
import { convertRawLatex } from "../src/transform/rawlatex.js";
import { renderDocumentTikz } from "../src/transform/tikz.js";
import type { WriteContext } from "../src/write/html.js";

/** The brand with bundled faces in place of the installed ones. */
export function fontless(brand: Brand): Brand {
  const sans = (style: "Regular" | "Bold" | "Italic") => bundledFont("SansSerif", style);
  const family = { regular: sans("Regular"), bold: sans("Bold"), italic: sans("Italic"), boldItalic: sans("Bold") };
  const mono = bundledFont("LMMono", "Regular");
  return { ...brand, fonts: { ...brand.fonts, families: { heading: family, body: family, mono: { regular: mono, bold: mono, italic: mono, boldItalic: mono } } } } as Brand;
}

export interface Built {
  scene: DeckScene;
  slides: SlideScene[];
  /** From laying out and checking the deck, not from reading the source. */
  diagnostics: Diagnostic[];
  codes: string[];
  ctx: WriteContext;
  doc: Document;
}

export function build(source: string, o: { from?: "markdown" | "latex"; brand?: Partial<Brand["slides"]>; files?: Record<string, string>; dir?: string } = {}): Built {
  const before = new Diagnostics();
  const pc = memoryContext(o.files ?? {}, undefined, before);
  const doc = o.from === "latex" ? parseLatex(source, pc) : parseMarkdown(source, pc);
  convertRawLatex(doc, pc);
  renderDocumentDiagrams(doc, before, undefined);
  renderDocumentTikz(doc, before, undefined, () => undefined);
  const numbering = numberDocument(doc, before);
  const citations = processCitations(doc, (doc.meta.bibliography ?? []).map((name) => ({ name, text: o.files?.[name] })), before);
  const diagnostics = new Diagnostics();
  const ctx: WriteContext = { doc, numbering, citations, macros: doc.meta.macros ?? {}, diagnostics, mathCache: new WeakMap() };
  const brand = fontless({ ...DEFAULT_BRAND, slides: { ...DEFAULT_BRAND.slides, ...o.brand } });
  const scene = buildDeck(ctx, { brand, images: { baseDir: o.dir ?? process.cwd(), allowPaths: [], allowNet: false, embed: false } });
  checkDeck(scene, diagnostics);
  const list = diagnostics.sorted();
  return { scene, slides: scene.slides, diagnostics: list, codes: list.map((d) => d.code), ctx, doc };
}

/** The boxes of a role. */
export const boxes = (s: SlideScene, role: string): SlideBox[] => s.boxes.filter((b) => b.role === role);

/** A box's text, a line per paragraph; "" for pictures and shapes. */
export function textOf(b: SlideBox | undefined): string {
  const join = (paras: TextBox["paras"]) => paras.map((p) => p.runs.map((r) => (r.lineBreak ? "\n" : r.text)).join("")).join("\n");
  if (b?.kind === "text") return join(b.paras);
  if (b?.kind === "table") return b.rows.map((r) => r.cells.map((c) => join(c.paras)).join(" | ")).join("\n");
  return "";
}

/** All text on a slide but its footer and number. */
export const slideText = (s: SlideScene): string => s.boxes.filter((b) => b.role !== "footer" && b.role !== "slide-number").map(textOf).filter(Boolean).join("\n");
