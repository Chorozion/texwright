/**
 * Word output: the document tree as a .docx with native, editable content.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import type { Brand } from "../../brand.js";
import type { LayoutOptions } from "../../layoutopts.js";
import type { ImagePolicy } from "../../write/assets.js";
import type { WriteContext } from "../../write/html.js";

export interface DocxOptions {
  images: ImagePolicy;
  brand: Brand;
  /** Paper, margins, header, footer, page numbers, body size, as resolved for the document. */
  layout: LayoutOptions;
}

export function writeDocx(_ctx: WriteContext, _o: DocxOptions): Uint8Array {
  throw new Error("Word output is not built yet");
}
