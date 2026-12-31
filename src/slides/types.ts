/**
 * The deck scene: slides with every box placed, measured and ready to draw.
 *
 * src/slides/ builds it from the document tree; the PowerPoint writer
 * (src/ooxml/pptx), the PDF and PNG drawers (src/slides/draw.ts) and the
 * slide checks (src/slides/check.ts) read it. One scene for all of them, so
 * what the checks measured is what each output shows. It does no drawing and
 * reads no files itself.
 *
 * Units are PostScript points; the origin is the slide's top left corner, y down.
 * Colours are "#rrggbb".
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import type { Block, Pos } from "../ast.js";
import type { Brand } from "../brand.js";
import type { ChartSpec } from "../chart.js";

/** Slide layouts. Each is also a layout in the PowerPoint file's master, under this name. */
export const SLIDE_LAYOUTS = ["title", "section", "content", "two-column", "comparison", "image", "image-text", "table", "chart", "quote", "statement", "blank"] as const;
export type SlideLayoutName = (typeof SLIDE_LAYOUTS)[number];

/** What a box is for: its place in the layout, and the PowerPoint placeholder it fills. */
export type BoxRole = "title" | "subtitle" | "body" | "left" | "right" | "left-title" | "right-title" | "media" | "caption" | "quote" | "attribution" | "card" | "footer" | "slide-number" | "logo" | "decoration";

export interface Run {
  text: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  mono?: boolean;
  smallCaps?: boolean;
  /** Raised or lowered text; `size` is already the reduced size. */
  script?: "super" | "sub";
  /** Points. Absent: the paragraph's size. */
  size?: number;
  color?: string;
  /** Behind the run (inline code). */
  highlight?: string;
  link?: { url: string } | { slide: number };
  /** Inline formula: TeX source without delimiters. `text` is then its plain reading. */
  math?: string;
  /** A line break before the next run; `text` is empty. */
  lineBreak?: boolean;
}

export interface Bullet {
  kind: "char" | "number";
  /** For "char". */
  char?: string;
  /** For "number": the value shown and its style. */
  value?: number;
  style?: "decimal" | "lower-alpha" | "upper-alpha" | "lower-roman" | "upper-roman";
  delim?: "." | ")" | "()";
  color?: string;
}

export interface SlidePara {
  runs: Run[];
  /** Outline level, 0 first. */
  level: number;
  /** Points: size of runs without their own. */
  size: number;
  bullet?: Bullet;
  /** Left edge of the text and of its first line (or bullet), in points from the box's inner edge. */
  indent: number;
  /** Where the first line (or the bullet) starts, from the box's inner edge too: 0 for a top-level bullet, whose text is at `indent`. */
  hanging: number;
  align: "left" | "center" | "right" | "justify";
  /** Line pitch as a multiple of the size. */
  lineSpacing: number;
  spaceBefore: number;
  spaceAfter: number;
  /** "heading" is a run-in heading inside a slide's body. */
  kind?: "text" | "code" | "heading";
  pos?: Pos;
}

export interface Stroke {
  color: string;
  width: number;
}

interface BoxBase {
  /** Unique in the slide, stable between runs: "title", "body", "body-2". */
  id: string;
  role: BoxRole;
  x: number;
  y: number;
  w: number;
  h: number;
  /** The measured height of what is inside, when it was laid out (more than h: overflow). */
  contentHeight?: number;
  /** The measured width of the widest thing that cannot break (more than the inner width: overflow). */
  contentWidth?: number;
  /** Decoration that may lie under or over other boxes. */
  overlapOk?: boolean;
  /** Where it came from in the source, for diagnostics. */
  pos?: Pos;
}

export interface TextBox extends BoxBase {
  kind: "text";
  paras: SlidePara[];
  /** Top, right, bottom, left. */
  insets: [number, number, number, number];
  valign: "top" | "middle" | "bottom";
  font: "heading" | "body" | "mono";
  color: string;
  fill?: string;
  stroke?: Stroke;
  /** Corner radius, points. */
  radius?: number;
  /** The text was shrunk from the brand's size by this factor (1 = not). */
  scale?: number;
}

export interface TableCellBox {
  paras: SlidePara[];
  colspan?: number;
  rowspan?: number;
  fill?: string;
  color?: string;
  valign?: "top" | "middle" | "bottom";
}

export interface TableBox extends BoxBase {
  kind: "table";
  columns: number[];
  rows: { height: number; header: boolean; cells: TableCellBox[] }[];
  /** Cell padding: vertical, horizontal. */
  padding: [number, number];
  rule: Stroke;
}

export interface ImageBox extends BoxBase {
  kind: "image";
  /** The file's bytes: PNG, JPEG, GIF or SVG as `mime` says. */
  bytes: Uint8Array;
  mime: string;
  /** Natural size in pixels (SVG: user units), when known. */
  natural?: [number, number];
  alt: string;
  /** Fractions cut from each side (top, right, bottom, left), for an image that fills its box. */
  crop?: [number, number, number, number];
  /** The picture is a chart, and these are its numbers: PowerPoint makes a native, editable chart of them. */
  chart?: ChartSpec;
}

/** A display formula, centred in its box. */
export interface MathBox extends BoxBase {
  kind: "math";
  tex: string;
  env?: string;
  size: number;
  color: string;
  number?: string;
  /** Rows numbered one by one (align, gather): a number or null per row. `number` is then the first. */
  tags?: (string | null)[];
}

export interface ShapeBox extends BoxBase {
  kind: "shape";
  shape: "rect" | "round-rect" | "ellipse" | "line";
  fill?: string;
  stroke?: Stroke;
  radius?: number;
}

export type SlideBox = TextBox | TableBox | ImageBox | MathBox | ShapeBox;

export interface SlideScene {
  /** 1-based. */
  number: number;
  layout: SlideLayoutName;
  /** Plain title, for bookmarks, accessibility and reports ("" when the slide has none). */
  title: string;
  background: string;
  /** Drawn in this order. */
  boxes: SlideBox[];
  /** Speaker notes. */
  notes?: Block[];
  /** 2 for the second slide of content that did not fit on one, and so on. */
  continued?: number;
  /** Anchor ids of what is on the slide (headings, figures, tables), for links. */
  anchors: string[];
  pos?: Pos;
}

export interface DeckScene {
  /** Points. 16:9 is 960 x 540, 4:3 is 720 x 540. */
  width: number;
  height: number;
  brand: Brand;
  title?: string;
  author?: string;
  lang?: string;
  /** Document macros, for formulas. */
  macros: Record<string, string>;
  slides: SlideScene[];
}
