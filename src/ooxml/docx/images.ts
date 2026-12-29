/**
 * Images for Word: reading them under the document's image rules, their size on the page, and the
 * DrawingML that shows them. PNG, JPEG, GIF and BMP go in as they are; SVG goes in as SVG with a
 * PNG beside it for readers that cannot draw it. A picture that carries its numbers becomes a chart
 * Word can edit. It converts no other format.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import { dirname } from "node:path";
import { type Inline, plainText } from "../../ast.js";
import { type BrandLogo, brandRgb } from "../../brand.js";
import type { ChartSpec } from "../../chart.js";
import { chartColors } from "../../charts/colors.js";
import type { Diagnostics } from "../../diagnostics.js";
import { contrast } from "../../lint.js";
import { isJpeg, parseJpeg } from "../../pdf/jpeg.js";
import { isPng } from "../../pdf/png.js";
import { svgToDrawing } from "../../svg/index.js";
import { type ImagePolicy, resolveImage } from "../../write/assets.js";
import { type ChartStyle, chartGraphic, chartParts } from "../chart.js";
import { svgToPng } from "../picture.js";
import { el } from "../xml.js";
import type { Media, Rels } from "./parts.js";
import { readBytes } from "../../util/files.js";

type ImageNode = Extract<Inline, { t: "Image" }>;

export interface Picture {
  bytes: Uint8Array;
  ext: "png" | "jpeg" | "gif" | "bmp";
  svg?: Uint8Array;
  /** Points. */
  width: number;
  height: number;
}

/** Word shows nothing smaller and refuses pictures over 22 inches. */
const MIN_SIDE = 0.5;
const MAX_SIDE = 1584;

export interface ImageBounds {
  /** Space for the picture, in points; percentages are of the width. */
  width: number;
  height: number;
  /** Body size, for "em". */
  em: number;
}

function dimension(spec: string | undefined, b: ImageBounds): number | undefined {
  const m = /^\s*(\d+(?:\.\d+)?)\s*(%|px|pt|cm|mm|in|em|ex|pc|rem|vw)?\s*$/.exec(spec ?? "");
  if (!m) return undefined;
  const v = Number(m[1]);
  switch (m[2] ?? "px") {
    case "%":
    case "vw":
      return (v / 100) * b.width;
    case "pt":
      return v;
    case "cm":
      return (v * 72) / 2.54;
    case "mm":
      return (v * 72) / 25.4;
    case "in":
      return v * 72;
    case "pc":
      return v * 12;
    case "em":
    case "rem":
      return v * b.em;
    case "ex":
      return v * b.em * 0.45;
    default:
      return v * 0.75;
  }
}

/** The format of a raster image, by its first bytes, and its size in pixels. */
function raster(b: Uint8Array): { ext: Picture["ext"]; width: number; height: number } | undefined {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (isPng(b) && b.length > 45) return { ext: "png", width: v.getUint32(16), height: v.getUint32(20) };
  if (isJpeg(b)) {
    const j = parseJpeg(b);
    return { ext: "jpeg", width: j.width, height: j.height };
  }
  const head = String.fromCharCode(...b.subarray(0, 6));
  if (/^GIF8[79]a$/.test(head) && b.length > 13) return { ext: "gif", width: v.getUint16(6, true), height: v.getUint16(8, true) };
  if (head.startsWith("BM") && b.length > 54) return { ext: "bmp", width: Math.abs(v.getInt32(18, true)), height: Math.abs(v.getInt32(22, true)) };
  return undefined;
}

export class Images {
  constructor(
    private readonly policy: ImagePolicy,
    private readonly diagnostics: Diagnostics,
    private readonly media: Media,
    private readonly chartStyle: ChartStyle,
  ) {}

  /** The picture for an image, or undefined when it cannot be shown (reported). `sizeOnly` leaves an SVG undrawn. */
  load(i: ImageNode, bounds: ImageBounds, sizeOnly = false): Picture | undefined {
    const d = this.diagnostics;
    const res = resolveImage(i.src, this.policy, d, i.pos);
    let bytes: Uint8Array | undefined;
    let mime = res.mime;
    const data = /^data:([^;,]+)[^,]*?(;base64)?,(.*)$/is.exec(i.src);
    const name = data ? "The data: image" : `Image ${i.src}`;
    try {
      if (data) {
        mime = data[1]!.toLowerCase();
        bytes = data[2] ? new Uint8Array(Buffer.from(data[3]!, "base64")) : new TextEncoder().encode(decodeURIComponent(data[3]!));
      } else if (res.path) bytes = new Uint8Array(readBytes(res.path));
    } catch (e) {
      d.add("IMG001", `${name} could not be read: ${(e as Error).message}`, i.pos);
      return undefined;
    }
    if (!bytes) {
      if (res.src && !res.missing && !res.blocked) d.add("IMG003", `Remote image ${i.src} is not downloaded for Word output`, i.pos, { hint: "Save the image next to the document and refer to the local file" });
      return undefined;
    }
    const want = { w: dimension(i.width, bounds), h: dimension(i.height, bounds) };
    if (mime === "image/svg+xml") return this.svg(bytes, i, name, res.path, want, bounds, sizeOnly);
    let r: ReturnType<typeof raster>;
    try {
      r = raster(bytes);
    } catch {
      r = undefined;
    }
    if (!r || !(r.width > 0 && r.height > 0)) {
      if (/webp|avif|pdf/.test(mime ?? "")) d.add("OFF002", `${name} is ${mime!.replace(/^.*\//, "").toUpperCase()}, which Word cannot show; its name stands in its place`, i.pos, { hint: "Save it as PNG, JPEG or SVG" });
      else d.add("IMG001", `${name} could not be read: not a PNG, JPEG, GIF, BMP or SVG file`, i.pos);
      return undefined;
    }
    return { bytes, ext: r.ext, ...fit(r.width * 0.75, r.height * 0.75, want, bounds) };
  }

  private svg(bytes: Uint8Array, i: ImageNode, name: string, path: string | undefined, want: { w?: number; h?: number }, bounds: ImageBounds, sizeOnly: boolean): Picture | undefined {
    const d = this.diagnostics;
    const text = new TextDecoder().decode(bytes);
    const policy = path ? { ...this.policy, baseDir: dirname(path) } : this.policy;
    const read = (href: string): Uint8Array | undefined => {
      const r = resolveImage(href, policy, d, i.pos);
      if (!r.path || r.mime === "image/svg+xml" || r.mime === "application/pdf") return undefined;
      try {
        return new Uint8Array(readBytes(r.path));
      } catch {
        return undefined;
      }
    };
    let size: { width: number; height: number };
    try {
      const drawing = svgToDrawing(text, { diagnostics: d, pos: i.pos });
      size = fit(drawing.width, drawing.height + drawing.depth, want, bounds);
    } catch (e) {
      d.add("IMG001", `${name} could not be drawn: ${(e as Error).message}`, i.pos);
      return undefined;
    }
    if (sizeOnly) return { bytes, ext: "png", ...size };
    const png = svgToPng(bytes, size.width, size.height, 200, read);
    if (!png) {
      d.add("IMG001", `${name} could not be drawn`, i.pos);
      return undefined;
    }
    // The SVG itself goes along only when it stands on its own: no scripts, nothing fetched, no entities.
    const own = !/<script|<foreignObject|<!DOCTYPE|<!ENTITY|\son[a-z]+\s*=|@import|url\(\s*["']?(?!#|["']?#|data:)|\bhref\s*=\s*["'](?!#|data:image\/(png|jpe?g))/i.test(text) && /\sxmlns\s*=\s*["']http:\/\/www\.w3\.org\/2000\/svg/.test(text);
    // Diagrams name the face texwright measured them in, which only its own output carries.
    const svg = own ? new TextEncoder().encode(text.replace(/KaTeX_SansSerif/g, "Segoe UI, Arial")) : undefined;
    return { bytes: png, ext: "png", ...(svg ? { svg } : {}), ...size };
  }

  /** `<w:drawing>` for the numbers behind a picture, as a chart Word can edit; undefined when they make none. */
  chart(i: ImageNode, spec: ChartSpec, p: Picture, id: number, rels: Rels, alt: string): string | undefined {
    let made: ReturnType<typeof chartParts>;
    try {
      const c = this.chartStyle;
      // The colors of the picture in PDF and HTML, told apart the same way.
      made = chartParts(spec, { ...c, colors: chartColors(spec, c.colors, contrast(brandRgb(c.background), [1, 1, 1]) > 4.5) });
    } catch (e) {
      this.diagnostics.add("OFF002", `The chart "${(alt || spec.title || "").slice(0, 60)}" is a picture in Word: ${(e as Error).message.split("\n")[0]}`, i.pos);
      return undefined;
    }
    const n = this.media.charts.length + 1;
    this.media.charts.push(made);
    const names = { id, name: `Chart ${id}`, descr: alt || spec.title || undefined, title: i.title || undefined };
    return `<w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0">${el("wp:extent", extent(p))}<wp:effectExtent l="0" t="0" r="0" b="0"/>${el("wp:docPr", names)}<wp:cNvGraphicFramePr/>${chartGraphic(rels.add("chart", `charts/chart${n}.xml`))}</wp:inline></w:drawing>`;
  }

  /** `<w:drawing>` for a picture. `id` is unique in the document; the relationships go to `rels`. */
  drawing(p: Picture, id: number, rels: Rels, alt: string, title?: string): string {
    const size = extent(p);
    const rid = rels.add("image", this.media.add(p.bytes, p.ext));
    const ext = p.svg
      ? `<a:extLst><a:ext uri="{28A0092B-C50C-407E-A947-70E740481C1C}"><a14:useLocalDpi xmlns:a14="http://schemas.microsoft.com/office/drawing/2010/main" val="0"/></a:ext><a:ext uri="{96DAC541-7B7A-43D3-8B79-37D633B846F1}"><asvg:svgBlip xmlns:asvg="http://schemas.microsoft.com/office/drawing/2016/SVG/main" r:embed="${rels.add("image", this.media.add(p.svg, "svg"))}"/></a:ext></a:extLst>`
      : "";
    const names = { id, name: `Picture ${id}`, descr: alt || undefined, title: title || undefined };
    return (
      `<w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0">${el("wp:extent", size)}<wp:effectExtent l="0" t="0" r="0" b="0"/>${el("wp:docPr", names)}` +
      '<wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr>' +
      `<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr>${el("pic:cNvPr", names)}<pic:cNvPicPr/></pic:nvPicPr>` +
      `<pic:blipFill>${el("a:blip", { "r:embed": rid }, ext)}<a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
      `<pic:spPr><a:xfrm><a:off x="0" y="0"/>${el("a:ext", size)}</a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing>`
    );
  }

  alt(i: ImageNode): string {
    return plainText(i.alt).trim();
  }
}

/** A picture's size in EMU, within what Word takes. */
function extent(p: Picture): { cx: number; cy: number } {
  const emu = (pt: number) => Math.round(Math.max(MIN_SIDE, Math.min(MAX_SIDE, pt)) * 12700);
  return { cx: emu(p.width), cy: emu(p.height) };
}

/** Natural size, then what the source asks for, then no larger than the space. */
function fit(width: number, height: number, want: { w?: number; h?: number }, b: ImageBounds): { width: number; height: number } {
  let w = want.w ?? width;
  let h = want.h ?? (w * height) / width;
  if (want.h && !want.w) w = (h * width) / height;
  const k = Math.min(1, b.width / w, b.height / h);
  w *= k;
  h *= k;
  return { width: w, height: h };
}

/** A brand's logo at its width, no taller than `maxHeight` points; undefined when Word cannot show it. */
export function logoPicture(logo: BrandLogo, maxHeight: number): (Picture & { alt: string }) | undefined {
  let natural = logo.natural;
  let ext: Picture["ext"] = "png";
  const svg = logo.mime === "image/svg+xml";
  try {
    if (svg) {
      if (!natural) {
        const d = svgToDrawing(new TextDecoder().decode(logo.bytes), {});
        natural = [d.width, d.height + d.depth];
      }
    } else {
      const r = raster(logo.bytes);
      if (!r) return undefined;
      ext = r.ext;
      natural = [r.width, r.height];
    }
  } catch {
    return undefined;
  }
  if (!natural || !(natural[0] > 0 && natural[1] > 0)) return undefined;
  const size = fit(logo.width, (logo.width * natural[1]) / natural[0], {}, { width: MAX_SIDE, height: maxHeight, em: 11 });
  const bytes = svg ? svgToPng(logo.bytes, size.width, size.height, 300) : logo.bytes;
  return bytes && { bytes, ext, ...(svg ? { svg: logo.bytes } : {}), ...size, alt: logo.alt };
}
