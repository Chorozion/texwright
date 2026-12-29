/**
 * A picture's own alternative text, given as an attribute (`{alt="..."}` in
 * Markdown, `[alt={...}]` in LaTeX), becomes the picture's alt. Without it the
 * caption doubles as the alt text. Every writer then reads one place.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */
import type { Document } from "../ast.js";
import { allInlines } from "./numbering.js";

export function liftImageAlt(doc: Document): void {
  allInlines(doc, (i) => {
    const alt = i.t === "Image" ? i.attr?.attrs?.alt : undefined;
    if (i.t !== "Image" || alt === undefined) return;
    const { alt: _, ...attrs } = i.attr!.attrs!;
    i.alt = alt ? [{ t: "Text", text: alt }] : [];
    i.attr = { ...i.attr, attrs };
    if (!Object.keys(attrs).length) delete i.attr.attrs;
    if (!Object.keys(i.attr).length) delete i.attr;
  });
}
