/**
 * PowerPoint output: a laid-out deck as a .pptx with native, editable content.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import type { DeckScene } from "../../slides/types.js";
import type { WriteContext } from "../../write/html.js";

export function writePptx(_scene: DeckScene, _ctx: WriteContext): Uint8Array {
  throw new Error("PowerPoint output is not built yet");
}
