/**
 * Pictures and charts as parts of the package: each stored once, whatever the number of slides
 * that show it, and an SVG with the PNG that older programs show instead.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import { createHash } from "node:crypto";
import type { Diagnostics } from "../../diagnostics.js";
import { createRasterWriter } from "../../raster/writer.js";
import { drawOps } from "../../layout/shipout.js";
import type { ImageBox } from "../../slides/types.js";
import { svgToDrawing } from "../../svg/index.js";
import { type ChartStyle, chartParts, chartRels } from "../chart.js";
import { svgToPng } from "../picture.js";
import type { Package } from "./package.js";

/** A picture's parts: the one every program can show, and the SVG it was made from. */
export interface StoredPicture {
  part: string;
  svg?: string;
}

/** What the bytes are, by how they start. sx! A file named .png that holds something else would be shown as a red cross. */
export function imageKind(bytes: Uint8Array, mime: string): "png" | "jpeg" | "gif" | "svg" | undefined {
  const at = (s: string): boolean => [...s].every((c, i) => bytes[i] === c.charCodeAt(0));
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return "jpeg";
  if (at("GIF8")) return "gif";
  return /svg/.test(mime) || /<svg[\s>]/.test(new TextDecoder().decode(bytes.subarray(0, 2000))) ? "svg" : undefined;
}

/** Sharp enough for a projector and small enough for mail: the picture's longer side in pixels. */
const FALLBACK_PIXELS = 1600;

/** Our own drawing of an SVG, for when picture.ts has none. */
function drawSvg(svg: Uint8Array, width: number, height: number, dpi: number): Uint8Array | undefined {
  try {
    const d = svgToDrawing(new TextDecoder().decode(svg), { widthPt: width, heightPt: height });
    if (!d.ops.length) return undefined;
    const writer = createRasterWriter({ dpi, transparent: true });
    drawOps(writer.addPage(width, height), d, 0, 0);
    writer.finish();
    return writer.pages[0]?.png();
  } catch {
    return undefined;
  }
}

export class Media {
  private readonly parts = new Map<string, string>();
  private readonly pictures = new Map<string, StoredPicture | undefined>();
  private images = 0;
  private charts = 0;

  constructor(
    private readonly pkg: Package,
    private readonly diagnostics: Diagnostics,
  ) {}

  /** The part for these bytes, stored the first time they are seen. */
  store(bytes: Uint8Array, extension: "png" | "jpeg" | "gif" | "svg"): string {
    const key = `${extension} ${createHash("sha256").update(bytes).digest("hex")}`;
    let part = this.parts.get(key);
    if (!part) {
      part = `ppt/media/image${++this.images}.${extension}`;
      this.parts.set(key, part);
      this.pkg.add(part, bytes);
    }
    return part;
  }

  /** A picture's parts, or undefined (and OFF002) when PowerPoint has no way to show it. */
  picture(b: Pick<ImageBox, "bytes" | "mime" | "w" | "h" | "alt" | "pos">): StoredPicture | undefined {
    const kind = b.bytes.length ? imageKind(b.bytes, b.mime) : undefined;
    if (!kind) {
      this.diagnostics.add("OFF002", `Picture "${b.alt.slice(0, 60)}" is ${b.mime || "of an unknown format"}, which PowerPoint cannot show; its description is there instead`, b.pos, { hint: "Save it as PNG, JPEG, GIF or SVG" });
      return undefined;
    }
    if (kind !== "svg") return { part: this.store(b.bytes, kind) };
    const width = Math.max(1, Math.min(4000, b.w));
    const height = Math.max(1, Math.min(4000, b.h));
    const key = `${createHash("sha256").update(b.bytes).digest("hex")} ${width.toFixed(1)} ${height.toFixed(1)}`;
    if (!this.pictures.has(key)) {
      const dpi = Math.max(30, Math.min(200, Math.round((FALLBACK_PIXELS * 72) / Math.max(width, height))));
      const png = svgToPng(b.bytes, width, height, dpi) ?? drawSvg(b.bytes, width, height, dpi);
      this.pictures.set(key, png && { part: this.store(png, "png"), svg: this.store(b.bytes, "svg") });
      if (!png) this.diagnostics.add("OFF002", `Picture "${b.alt.slice(0, 60)}" could not be drawn; its description is there instead`, b.pos, { hint: "Open the SVG in a browser to check it, or save it as PNG" });
    }
    return this.pictures.get(key);
  }

  /** A chart part with its workbook, or undefined when the numbers don't make a chart. */
  chart(b: ImageBox, style: ChartStyle): string | undefined {
    if (!b.chart) return undefined;
    let made: ReturnType<typeof chartParts>;
    try {
      made = chartParts(b.chart, style);
    } catch (e) {
      this.diagnostics.add("OFF002", `The chart "${b.alt.slice(0, 60)}" is a picture in PowerPoint: ${(e as Error).message.split("\n")[0]}`, b.pos);
      return undefined;
    }
    const n = ++this.charts;
    const part = `ppt/charts/chart${n}.xml`;
    this.pkg.addRaw(part, made.chart, made.chartType, chartRels(`../embeddings/Microsoft_Excel_Worksheet${n}.xlsx`));
    this.pkg.add(`ppt/embeddings/Microsoft_Excel_Worksheet${n}.xlsx`, made.workbook);
    return part;
  }
}
