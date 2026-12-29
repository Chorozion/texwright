/**
 * Pictures for Office files: older Word and PowerPoint, and most other readers, show an SVG
 * only through a PNG stored next to it. The SVG is drawn with texwright's own renderer and
 * rasterizer. It does not read files: images an SVG links to come from the caller's resolver.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import type { DrawOp, ImageRef } from "../layout/types.js";
import { drawOps } from "../layout/shipout.js";
import { type RasterWriter, createRasterWriter } from "../raster/index.js";
import { isEmbeddedImage, svgToDrawing } from "../svg/index.js";

/** Enough for a full page at 200 dpi; larger pictures are drawn with fewer dots per inch. */
const MAX_PIXELS = 8_000_000;

/** Images inside the drawing are registered with the writer; ones it cannot read are left out. */
function register(ops: DrawOp[], writer: RasterWriter): DrawOp[] {
  return ops.filter((op) => {
    if (op.op === "group") {
      op.ops = register(op.ops, writer);
      if (op.mask) op.mask.ops = register(op.mask.ops, writer);
    } else if (op.op === "image" && isEmbeddedImage(op.image)) {
      try {
        op.image = writer.addImage(op.image.bytes);
      } catch {
        return false;
      }
    }
    return true;
  });
}

/**
 * An SVG drawn to PNG at a size in points, on a transparent ground, or undefined when it cannot be
 * drawn. `read` gives the bytes of an image file the SVG links to; without it such images are left out.
 */
export function svgToPng(svg: Uint8Array, width: number, height: number, dpi = 200, read?: (href: string) => Uint8Array | undefined): Uint8Array | undefined {
  if (!(width > 0 && height > 0 && Number.isFinite(width * height))) return undefined;
  const fit = Math.min(dpi, 72 * Math.sqrt(MAX_PIXELS / (width * height)));
  if (fit < 10) return undefined;
  try {
    const writer = createRasterWriter({ dpi: fit, transparent: true });
    const resolveImage = (href: string): ImageRef | undefined => {
      const bytes = read?.(href);
      try {
        return bytes && writer.addImage(bytes);
      } catch {
        return undefined;
      }
    };
    const drawing = svgToDrawing(new TextDecoder().decode(svg), { widthPt: width, heightPt: height, resolveImage });
    if (!drawing.ops.length) return undefined;
    drawing.ops = register(drawing.ops, writer);
    const page = writer.addPage(width, height);
    // The drawing keeps its proportions, so it may be smaller than the page in one direction.
    drawOps(page, drawing, (width - drawing.width) / 2, drawing.depth + (height - drawing.height - drawing.depth) / 2);
    return writer.pages[0]?.png();
  } catch {
    return undefined;
  }
}
