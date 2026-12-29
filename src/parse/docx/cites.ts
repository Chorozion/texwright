/**
 * Citations out of a Word file. The writer leaves the keys in fields and the reference list as text, but the
 * bibliography they came from is not in the file, and a reference list written out by hand is
 * always numbered. So what a citation showed is kept beside it, and where the numbered
 * form would print something else (author and year, a name before the number), the text stands.
 *
 * With the bibliography named again (`--bibliography refs.bib`) nothing of this is needed: the citations are live.
 *
 * It does not read the fields of Zotero, EndNote or Word's own sources; their text stays as it is.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import type { Block, CiteItem, Document, Inline } from "../../ast.js";
import type { Diagnostics } from "../../diagnostics.js";
import { allInlines } from "../../transform/numbering.js";

type Cite = Extract<Inline, { t: "Cite" }>;
type Bibliography = Extract<Block, { t: "Bibliography" }>;

/** What a citation showed in Word. */
export const citationText = new WeakMap<Cite, string>();
/** How a reference list stood there: with "[1]" before each entry, and under which heading. */
export const listLook = new WeakMap<Bibliography, { labelled: boolean; heading?: Extract<Block, { t: "Heading" }> }>();

const anchor = (key: string): string => `ref-${key.replace(/[^\p{L}\p{N}_:.-]+/gu, "-")}`;

/** Makes the citations of a document from Word print what they did there. The document is changed in place. */
export function settleCitations(doc: Document, diagnostics: Diagnostics): void {
  const at = doc.blocks.findIndex((b) => b.t === "Bibliography" && listLook.has(b));
  if (at < 0) return;
  const list = doc.blocks[at] as Bibliography;
  const look = listLook.get(list)!;
  if (doc.meta.bibliography?.length) {
    doc.blocks[at] = { t: "Bibliography" };
    if (!look.labelled) doc.meta.citationStyle ??= "author-year";
    return;
  }
  let changed = 0;
  allInlines(doc, (i) => {
    if (i.t !== "Cite") return;
    const shown = citationText.get(i);
    if (!shown || (look.labelled && i.mode === "paren")) return;
    const { items } = i;
    if (!look.labelled) changed++;
    become(i, look.labelled ? numbered(shown, items) : items.length === 1 ? [{ t: "Link", url: `#${anchor(items[0]!.key)}`, content: [{ t: "Text", text: shown }] }] : [{ t: "Text", text: shown }]);
  });
  if (look.labelled) return;
  const heading: Block = look.heading ?? { t: "Heading", level: 1, content: [{ t: "Text", text: "References" }], numbered: false, attr: { classes: ["unnumbered"] } };
  doc.blocks.splice(at, 1, heading, ...(list.items ?? []).map((it): Block => ({ t: "Para", content: [{ t: "Span", attr: { id: anchor(it.key) }, content: [] }, ...it.content] })));
  if (changed)
    diagnostics.add("DOCX003", `${changed} citation${changed > 1 ? "s" : ""} by author and year ${changed > 1 ? "are" : "is"} now text: the bibliography they came from is not in the Word file`, undefined, {
      hint: "With the .bib file at hand, --bibliography refs.bib keeps them as citations",
    });
}

/** "Evans [2]": the words as text, each number in brackets as a citation of its own. */
function numbered(shown: string, items: CiteItem[]): Inline[] {
  const pieces = shown.split(/(\[[^\][]*\])/);
  const text = (s: string): Inline[] => (s ? [{ t: "Text", text: s }] : []);
  if ((pieces.length - 1) / 2 !== items.length) return text(shown);
  return pieces.flatMap((s, k) => {
    if (k % 2 === 0) return text(s);
    const { prefix: _, ...item } = items[(k - 1) / 2]!;
    return [{ t: "Cite", mode: "paren", items: [item] }];
  });
}

function become(node: Inline, to: Inline[]): void {
  const target = node as unknown as Record<string, unknown>;
  for (const k of Object.keys(target)) delete target[k];
  Object.assign(target, to.length === 1 ? to[0] : { t: "Span", attr: {}, content: to });
}
