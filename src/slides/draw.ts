/**
 * Drawing a deck: every box of a scene as real text and vector graphics on a PdfPage. The PDF
 * writer and the rasterizer share that interface, so a preview shows what the PDF shows.
 *
 * It draws what the scene says, even where that overflows, so mistakes can be seen. Speaker
 * notes are not drawn.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import { type DrawOp, type ShipOptions, makeWalker, shapeText } from "../layout/index.js";
import { drawOps } from "../layout/shipout.js";
import type { Color, HBox, PathCommand } from "../layout/types.js";
import type { PdfDocumentWriter, PdfPage } from "../pdf/api.js";
import { rgb } from "./color.js";
import { type FaceRole, type Faces, facesOf, faceStyle } from "./faces.js";
import { type Line, Measurer, type ParaLayout, type TextLayout, bulletText } from "./measure.js";
import { SVG, drawingOf, registered } from "./picture.js";
import type { DeckScene, ImageBox, MathBox, SlideBox, SlidePara, SlideScene, TableBox, TextBox } from "./types.js";

export const slideDest = (n: number): string => `slide-${n}`;

/** A rounded or square rectangle, y up. */
function outline(x: number, y: number, w: number, h: number, radius: number): PathCommand[] {
  const r = Math.min(radius, w / 2, h / 2);
  if (!(r > 0)) return [["M", x, y], ["L", x + w, y], ["L", x + w, y + h], ["L", x, y + h], ["Z"]];
  const k = r * 0.5523;
  return [
    ["M", x + r, y],
    ["L", x + w - r, y],
    ["C", x + w - r + k, y, x + w, y + r - k, x + w, y + r],
    ["L", x + w, y + h - r],
    ["C", x + w, y + h - r + k, x + w - r + k, y + h, x + w - r, y + h],
    ["L", x + r, y + h],
    ["C", x + r - k, y + h, x, y + h - r + k, x, y + h - r],
    ["L", x, y + r],
    ["C", x, y + r - k, x + r - k, y, x + r, y],
    ["Z"],
  ];
}

class Drawer {
  private page!: PdfPage;
  private readonly measurer: Measurer;
  private readonly faces: Faces;
  private readonly walker;

  constructor(
    private readonly writer: PdfDocumentWriter,
    private readonly scene: DeckScene,
    private readonly refused: (b: ImageBox, reason: string) => void,
  ) {
    this.faces = facesOf(scene.brand);
    this.measurer = new Measurer(this.faces, scene.macros);
    this.walker = makeWalker(writer);
  }

  /** Top-down y on a page that counts from the bottom. */
  private up(y: number): number {
    return this.scene.height - y;
  }

  private fillRect(x: number, y: number, w: number, h: number, color: string, radius = 0): void {
    if (!(w > 0 && h > 0)) return;
    if (radius > 0) this.page.path(outline(x, this.up(y + h), w, h, radius), { fill: rgb(color) });
    else this.page.rect(x, this.up(y + h), w, h, rgb(color));
  }

  slide(s: SlideScene): void {
    const { width, height } = this.scene;
    this.page = this.writer.addPage(width, height);
    this.fillRect(0, 0, width, height, s.background);
    this.page.destination(slideDest(s.number), 0, height);
    for (const b of s.boxes) this.box(b);
  }

  private box(b: SlideBox): void {
    switch (b.kind) {
      case "shape":
        this.shape(b);
        return;
      case "image":
        this.image(b);
        return;
      case "math":
        this.math(b);
        return;
      case "table":
        this.table(b);
        return;
      case "text":
        this.text(b);
        return;
    }
  }

  private shape(b: Extract<SlideBox, { kind: "shape" }>): void {
    const stroke = b.stroke ? { stroke: rgb(b.stroke.color), lineWidth: b.stroke.width } : {};
    const fill = b.fill ? { fill: rgb(b.fill) } : {};
    if (!b.stroke && !b.fill) return;
    if (b.shape === "line") {
      if (b.stroke) this.page.path([["M", b.x, this.up(b.y)], ["L", b.x + b.w, this.up(b.y + b.h)]], stroke);
      return;
    }
    const y = this.up(b.y + b.h);
    if (b.shape === "ellipse") this.page.path(outline(b.x, y, b.w, b.h, Math.min(b.w, b.h) / 2), { ...fill, ...stroke });
    else this.page.path(outline(b.x, y, b.w, b.h, b.shape === "round-rect" ? (b.radius ?? 8) : 0), { ...fill, ...stroke });
  }

  // ---------------------------------------------------------------- text

  private text(b: TextBox): void {
    const [t, r, bt, l] = b.insets;
    if (b.fill || b.stroke) {
      const style = { ...(b.fill ? { fill: rgb(b.fill) } : {}), ...(b.stroke ? { stroke: rgb(b.stroke.color), lineWidth: b.stroke.width } : {}) };
      this.page.path(outline(b.x, this.up(b.y + b.h), b.w, b.h, b.radius ?? 0), style);
    }
    const inner = Math.max(1, b.w - l - r);
    const layout = this.measurer.text(b.paras, inner, b.font);
    const spare = b.h - t - bt - layout.height;
    const down = b.valign === "top" || spare < 0 ? 0 : b.valign === "middle" ? spare / 2 : spare;
    this.paras(layout, b.x + l, b.y + t + down, inner, b.font, b.color);
  }

  private paras(layout: TextLayout, x: number, y: number, width: number, role: FaceRole, color: string): void {
    for (const p of layout.paras) this.para(p.para, p.layout, x, y + p.top, width, role, color);
  }

  private para(p: SlidePara, layout: ParaLayout, x: number, y: number, width: number, role: FaceRole, color: string): void {
    layout.lines.forEach((line, k) => {
      const room = width - line.x - line.width;
      const shift = p.align === "right" ? room : p.align === "center" ? (width - line.width) / 2 - line.x : 0;
      const at = x + line.x + shift;
      const base = y + line.top + line.baseline;
      if (!k && p.bullet) this.bullet(p, x + p.hanging + (p.align === "left" || p.align === "justify" ? 0 : shift), base, role, color);
      this.lineAt(line, at, base, p, color);
    });
  }

  private bullet(p: SlidePara, x: number, base: number, role: FaceRole, color: string): void {
    const b = p.bullet!;
    this.glyphs(bulletText(b), role, false, false, p.size, x, base, rgb(b.color ?? color));
  }

  /** Shaped text at a place; gives its width. */
  private glyphs(text: string, role: FaceRole, bold: boolean, italic: boolean, size: number, x: number, base: number, color: Color): number {
    let at = x;
    let space = false;
    for (const n of shapeText(text, { ...faceStyle(this.faces, role, bold, italic, size), color, collapseSpaces: false })) {
      if (n.t === "glyphs") {
        this.page.glyphs(n.font, n.size, at, this.up(base), n.gids, n.advances, n.text, color, n.yOffsets, undefined, n.hscale, space);
        at += n.width;
        space = false;
      } else if (n.t === "glue" || n.t === "kern") {
        at += n.width;
        if (n.t === "glue") space = true;
      }
    }
    return at - x;
  }

  private lineAt(line: Line, x: number, base: number, p: SlidePara, color: string): void {
    for (const q of line.pieces) {
      const { run } = q;
      const at = x + q.x;
      const paint = rgb(run.color ?? color);
      const bold = !!run.bold || p.kind === "heading";
      // Raised and lowered marks: a third of the text's size up, a sixth down.
      const outer = p.size;
      const lift = run.script === "super" ? outer * 0.33 : run.script === "sub" ? -outer * 0.14 : 0;
      const y = base - lift;
      if (run.highlight) this.fillRect(at - 1, y - q.size * 0.86, q.width + 2, q.size * 1.12, run.highlight, 2);
      if (q.math) this.formula(q.math, at, y, paint);
      else if (q.text.trim()) this.glyphs(q.text, q.role, bold, !!run.italic, q.size, at, y, paint);
      const thick = Math.max(0.5, q.size * 0.055);
      if (run.underline || (run.link && "url" in run.link)) this.page.rect(at, this.up(y + q.size * 0.14), q.width, thick, paint);
      if (run.strike) this.page.rect(at, this.up(y - q.size * 0.28), q.width, thick, paint);
      if (run.link) this.page.link(at, this.up(base + (line.height - line.baseline)), q.width, line.height, "slide" in run.link ? { dest: slideDest(run.link.slide) } : { url: run.link.url });
    }
  }

  // ---------------------------------------------------------------- formulas

  /** Parts of a formula without a colour of their own take the text's. */
  private formula(box: HBox, x: number, base: number, color: Color): void {
    const ship: ShipOptions = { pageWidth: this.scene.width, pageHeight: this.scene.height, margins: { top: 0, right: 0, bottom: 0, left: 0 } };
    const page = this.page;
    // sx: math boxes leave plain ink uncoloured (black); on a slide that would be black on navy.
    const tinted: PdfPage = Object.assign(Object.create(page) as PdfPage, {
      glyphs: (...a: Parameters<PdfPage["glyphs"]>) => {
        a[7] ??= color;
        page.glyphs(...a);
      },
      rect: (rx: number, ry: number, w: number, h: number, fill: Color) => page.rect(rx, ry, w, h, fill[0] + fill[1] + fill[2] === 0 ? color : fill),
    });
    const bound = this.walker.use(tinted, ship);
    bound.hbox(box, x, base);
  }

  private math(b: MathBox): void {
    const box = this.measurer.display(b, b.w);
    const x = b.x + Math.max(0, (b.w - box.width) / 2);
    this.formula(box, x, b.y + Math.max(0, (b.h - box.height - box.depth) / 2) + box.height, rgb(b.color));
  }

  // ---------------------------------------------------------------- tables

  private table(b: TableBox): void {
    const cells = this.measurer.cells(b);
    const [pv, ph] = b.padding;
    for (const c of cells) if (c.cell.fill) this.fillRect(b.x + c.x, b.y + c.y, c.w, c.h, c.cell.fill);
    // Hairlines between body rows, not through cells that span them.
    const width = b.columns.reduce((a, v) => a + v, 0);
    const last = b.rows.length;
    const rule = rgb(b.rule.color);
    for (const c of cells) {
      const row = c.row + Math.max(1, c.cell.rowspan ?? 1);
      const header = b.rows[c.row]!.header;
      if (header && b.rows[row]?.header) this.page.rect(b.x + c.x + ph, this.up(b.y + c.y + c.h), Math.max(0, c.w - 2 * ph), b.rule.width, rule);
      else if (!header) this.page.rect(b.x + c.x, this.up(b.y + c.y + c.h + (row >= last ? b.rule.width / 2 : 0)), Math.min(c.w, width - c.x), b.rule.width, rule);
    }
    for (const c of cells) {
      const text = c.text.height;
      const spare = c.h - 2 * pv - text;
      const down = spare <= 0 || (c.cell.valign ?? "top") === "top" ? 0 : c.cell.valign === "middle" ? spare / 2 : spare;
      this.paras(c.text, b.x + c.x + ph, b.y + c.y + pv + down, Math.max(1, c.w - 2 * ph), "body", c.cell.color ?? this.scene.brand.colors.text);
    }
  }

  // ---------------------------------------------------------------- pictures

  private image(b: ImageBox): void {
    const [ct, cr, cb, cl] = b.crop ?? [0, 0, 0, 0];
    const page = this.page;
    // The whole picture's place; a crop shows only the box's part of it.
    const w = b.w / Math.max(0.01, 1 - cl - cr);
    const h = b.h / Math.max(0.01, 1 - ct - cb);
    const x = b.x - w * cl;
    const y = b.y - h * ct;
    if (!(w > 0 && h > 0)) return;
    const cropped = !!b.crop;
    if (cropped) {
      page.save();
      page.clip(outline(b.x, this.up(b.y + b.h), b.w, b.h, 0));
    }
    try {
      if (b.mime === SVG) {
        const d = drawingOf(b.bytes);
        const dh = d.height + d.depth;
        if (d.width > 0 && dh > 0) {
          const ops: DrawOp[] = registered(d.ops, this.writer);
          page.save();
          page.transform([w / d.width, 0, 0, h / dh, x, this.up(y + h) + (d.depth * h) / dh]);
          drawOps(page, { ...d, ops }, 0, 0);
          page.restore();
        }
      } else page.image(this.writer.addImage(b.bytes), x, this.up(y + h), w, h);
    } catch (e) {
      // Not a picture this writer can show (GIF, a damaged file): its place and what it shows.
      this.refused(b, (e as Error).message.split("\n")[0]!);
      this.placeholder(b);
    }
    if (cropped) page.restore();
  }

  private placeholder(b: ImageBox): void {
    const c = this.scene.brand.colors;
    this.page.path(outline(b.x, this.up(b.y + b.h), b.w, b.h, 0), { fill: rgb(c.surface), stroke: rgb(c.rule), lineWidth: 1 });
    if (b.alt) this.glyphs(b.alt.slice(0, 80), "body", false, false, 12, b.x + 10, b.y + 22, rgb(c.text));
  }
}

/** Every slide on its own page of `writer`. `refused` hears of pictures the writer cannot show. */
export function drawDeck(writer: PdfDocumentWriter, scene: DeckScene, refused: (b: ImageBox, reason: string) => void = () => {}): void {
  const d = new Drawer(writer, scene, refused);
  for (const s of scene.slides) d.slide(s);
}
