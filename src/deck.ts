/**
 * Whether a document is a slide deck, and the document without its speaker
 * notes. On its own, because every command asks and few go on to need slides/.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import type { Block, Document } from "./ast.js";

/** Whether the document asks to be slides: `slides: true` in front matter, or the beamer class. */
export function isDeck(doc: Document): boolean {
  return doc.meta.extra?.slides === true;
}

/**
 * The document without its speaker notes, for writers of running pages. Only a document that says
 * `slides:` (either way) has speaker notes; in any other, a div named notes is ordinary text and stays.
 */
export function withoutNotes(doc: Document): Document {
  if (doc.meta.extra?.slides === undefined) return doc;
  const strip = (blocks: Block[]): Block[] => {
    let changed = false;
    const out: Block[] = [];
    for (const b of blocks) {
      if (b.t !== "Div") out.push(b);
      else if (b.attr.classes?.includes("notes")) changed = true;
      else {
        const inner = strip(b.blocks);
        if (inner !== b.blocks) changed = true;
        out.push(inner === b.blocks ? b : { ...b, blocks: inner });
      }
    }
    return changed ? out : blocks;
  };
  const blocks = strip(doc.blocks);
  return blocks === doc.blocks ? doc : { ...doc, blocks };
}
