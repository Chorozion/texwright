/**
 * Pictures on slides: reading them under the document's folder rules, their natural size, and
 * SVG as vector drawings shared by the drawer and the checks.
 *
 * It places nothing. Formats no output can show are reported here, once, where the document
 * names them.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import { readFileSync } from "node:fs";
import { dirname } from "node:path";
import { type Inline, plainText } from "../ast.js";
import { type ChartSpec, chartOf } from "../chart.js";
import type { Diagnostics } from "../diagnostics.js";
import type { DrawOp, Drawing, ImageRef } from "../layout/types.js";
import type { PdfDocumentWriter } from "../pdf/api.js";
import { imageId } from "../pdf/images.js";
import { type EmbeddedImageRef, decodeDataUrl, isEmbeddedImage, rasterSize } from "../svg/image.js";
import { svgToDrawing } from "../svg/index.js";
import { type ImagePolicy, resolveImage } from "../write/assets.js";

type ImageNode = Extract<Inline, { t: "Image" }>;

export interface Picture {
  bytes: Uint8Array;
  mime: string;
  natural: [number, number];
  alt: string;
  chart?: ChartSpec;
  /** Drawn by texwright (Mermaid, TikZ, a chart). */
  diagram: boolean;
}

export const SVG = "image/svg+xml";

const drawings = new WeakMap<Uint8Array, Drawing>();

/** Images an SVG refers to by file, read beside it under the same folder rules. */
function readerFor(path: string, policy: ImagePolicy, diagnostics: Diagnostics, node: ImageNode): (href: string) => ImageRef | undefined {
  const beside = { ...policy, baseDir: dirname(path) };
  return (href) => {
    const r = resolveImage(href, beside, diagnostics, node.pos);
    if (!r.path || (r.mime !== "image/png" && r.mime !== "image/jpeg")) return undefined;
    try {
      const bytes = new Uint8Array(readFileSync(r.path));
      const format = r.mime === "image/png" ? "png" : "jpeg";
      const size = rasterSize(bytes, format);
      return size && ({ id: imageId(bytes), pixelWidth: size.width, pixelHeight: size.height, bytes, format } as EmbeddedImageRef);
    } catch {
      return undefined;
    }
  };
}

/** An SVG's drawing at its natural size, made once per picture. */
export function drawingOf(bytes: Uint8Array): Drawing {
  let d = drawings.get(bytes);
  if (!d) drawings.set(bytes, (d = svgToDrawing(new TextDecoder().decode(bytes))));
  return d;
}

/** The smallest text in a drawing, in its own points; undefined when it has none. Raised and lowered marks count at their size. */
export function smallestText(ops: readonly DrawOp[], scale = 1): number | undefined {
  let least: number | undefined;
  const see = (v: number | undefined) => {
    if (v !== undefined && (least === undefined || v < least)) least = v;
  };
  let k = scale;
  const kept: number[] = [];
  for (const op of ops) {
    if (op.op === "save") kept.push(k);
    else if (op.op === "restore") k = kept.pop() ?? scale;
    else if (op.op === "transform") k *= Math.sqrt(Math.abs(op.m[0] * op.m[3] - op.m[1] * op.m[2]));
    else if (op.op === "group") see(smallestText(op.ops, k));
    else if (op.op === "glyphs" && op.run.text.some((t) => t.trim())) see(op.run.size * k);
  }
  return least;
}

/** A drawing whose images are known to `writer`; ones it cannot read are left out. */
export function registered(ops: readonly DrawOp[], writer: PdfDocumentWriter): DrawOp[] {
  const out: DrawOp[] = [];
  for (const op of ops) {
    if (op.op === "group") out.push({ ...op, ops: registered(op.ops, writer), ...(op.mask ? { mask: { ...op.mask, ops: registered(op.mask.ops, writer) } } : {}) });
    else if (op.op === "image" && isEmbeddedImage(op.image)) {
      try {
        out.push({ ...op, image: writer.addImage(op.image.bytes) });
      } catch {
        // Reported when the picture was read.
      }
    } else out.push(op);
  }
  return out;
}

function gifSize(b: Uint8Array): { width: number; height: number } | undefined {
  if (b.length < 10 || b[0] !== 0x47 || b[1] !== 0x49 || b[2] !== 0x46) return undefined;
  const width = b[6]! | (b[7]! << 8);
  const height = b[8]! | (b[9]! << 8);
  return width && height ? { width, height } : undefined;
}

/** The picture an image node names, or undefined with the reason reported. */
export function loadPicture(node: ImageNode, policy: ImagePolicy, diagnostics: Diagnostics): Picture | undefined {
  const res = resolveImage(node.src, policy, diagnostics, node.pos);
  let bytes: Uint8Array | undefined;
  let mime = res.mime;
  if (/^data:/i.test(node.src)) {
    const d = decodeDataUrl(node.src);
    if (d) ({ bytes, mime } = d);
    else diagnostics.add("IMG001", "A data: image URL could not be decoded", node.pos);
  } else if (res.path) {
    try {
      bytes = new Uint8Array(readFileSync(res.path));
    } catch (e) {
      diagnostics.add("IMG001", `Image ${node.src} could not be read: ${(e as Error).message}`, node.pos);
    }
  } else if (/^https?:/i.test(node.src) && !res.blocked) {
    diagnostics.add("IMG003", `Remote image ${node.src} is not downloaded for slides`, node.pos, { hint: "Save the image next to the document and refer to the local file" });
  }
  if (!bytes || !mime) return undefined;
  const name = node.src.startsWith("data:") ? "in the document" : node.src;
  let size: { width: number; height: number } | undefined;
  if (mime === SVG) {
    const drawing = svgToDrawing(new TextDecoder().decode(bytes), { diagnostics, pos: node.pos, ...(res.path ? { resolveImage: readerFor(res.path, policy, diagnostics, node) } : {}) });
    drawings.set(bytes, drawing);
    const height = drawing.height + drawing.depth;
    // An unreadable SVG was reported by the reader, and comes back empty.
    if (!(drawing.width > 0 && height > 0)) return undefined;
    size = { width: drawing.width / 0.75, height: height / 0.75 };
  } else if (mime === "image/png" || mime === "image/jpeg") {
    // What the bytes are counts, not what the name says.
    const png = bytes[0] === 0x89;
    mime = png ? "image/png" : "image/jpeg";
    size = rasterSize(bytes, png ? "png" : "jpeg");
  } else if (mime === "image/gif") size = gifSize(bytes);
  else {
    diagnostics.add("IMG003", `Image ${name} is ${mime.replace("image/", "").replace("application/", "").toUpperCase()}, which slides cannot show`, node.pos, { hint: "Export it as SVG (vector), PNG or JPEG" });
    return undefined;
  }
  if (!size) {
    diagnostics.add("IMG001", `Image ${name} could not be read: it is not a valid ${mime.replace("image/", "").toUpperCase()} file`, node.pos);
    return undefined;
  }
  const chart = chartOf(node);
  return {
    bytes,
    mime,
    natural: [size.width, size.height],
    alt: plainText(node.alt).trim() || node.attr?.attrs?.alt || node.title || "",
    diagram: !!node.attr?.classes?.includes("tw-diagram"),
    ...(chart ? { chart } : {}),
  };
}
