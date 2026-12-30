/**
 * Reads a Word file (.docx) into the document tree.
 *
 *   styles.ts     what each style means          reader.ts   runs, fields, pictures, notes
 *   numbering.ts  Word's own counting            tables.ts   tables, and tables that are none
 *   math.ts       OMML to TeX                    blocks.ts   lists, figures, quotations, references
 *   charts.ts     charts to ```chart blocks      meta.ts     title block and page setup
 *   shell.ts      what a file written back keeps of the original
 *
 * The tree has no positions: a Word file has no lines. Pictures are data: addresses in the tree.
 * What has no place in it is told once for each kind (DOCX002), and what was read a likely way
 * too (DOCX003). A file that can't be read is DOCX001 and an empty document, never an exception.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import { type Document, emptyDocument } from "../../ast.js";
import type { Diagnostics } from "../../diagnostics.js";
import { OfficePackage, kid, kids, local } from "../../ooxml/package.js";
import { ZipError } from "../../ooxml/ziperror.js";
import type { XmlElement } from "../../svg/xml.js";
import { assignHeadingIds } from "../md/finish.js";
import { BlockBuilder } from "./blocks.js";
import { Losses } from "./losses.js";
import { coreProperties, guessHeadings, hasMacros, pageSetup, properties, titleBlock } from "./meta.js";
import { Numbering } from "./numbering.js";
import { DocxReader } from "./reader.js";
import { StyleSheet } from "./styles.js";
import { readTable } from "./tables.js";

export { type DocxShell, readShell } from "./shell.js";

export interface DocxInput {
  diagnostics: Diagnostics;
  /** Named in what is reported. */
  file?: string;
}

export function parseDocx(bytes: Uint8Array, ctx: DocxInput): Document {
  const fail = (why: string, hint?: string): Document => {
    ctx.diagnostics.add("DOCX001", `The Word file can't be read: ${why}`, undefined, hint ? { hint } : undefined);
    return emptyDocument();
  };
  try {
    return read(bytes, ctx.diagnostics);
  } catch (e) {
    if (e instanceof ZipError) return fail(e.message, /old Office file/.test(e.message) ? "Open it in Word and save it as .docx, without a password" : undefined);
    // sx! Deep nesting or a size no one expected must not take the process down with it.
    if (e instanceof RangeError) return fail("it nests too deeply or holds too much");
    throw e;
  }
}

function read(bytes: Uint8Array, diagnostics: Diagnostics): Document {
  const pkg = new OfficePackage(bytes);
  const main = pkg.target("", { type: "officeDocument" }) ?? "word/document.xml";
  const root = pkg.xml(main);
  if (!root) throw new ZipError(pkg.zip.has("ppt/presentation.xml") ? "it is a PowerPoint file" : pkg.zip.has("xl/workbook.xml") ? "it is an Excel file" : "it has no document part");
  const body = kid(root, "body");
  if (!body) throw new ZipError(local(root) === "document" ? "its document is empty" : "its document part is something else");

  const losses = new Losses();
  const part = (type: string): XmlElement | undefined => {
    try {
      const name = pkg.target(main, { type });
      return name === undefined ? undefined : pkg.xml(name);
    } catch {
      losses.add("damaged");
      return undefined;
    }
  };
  const styles = new StyleSheet(part("styles"));
  const numbering = new Numbering(part("numbering"), (id) => styles.numberingOf(id));
  const reader = new DocxReader(pkg, main, styles, numbering, losses);
  const builder = new BlockBuilder(reader);
  reader.hooks = {
    blocks: (items, note) => builder.build(items, { note, depth: 1 }),
    table: readTable,
    inlines: (item) => builder.inlines(item),
  };

  const doc = emptyDocument();
  // The document's own page setup stands last, but how wide its lines are is needed from the start.
  reader.measure(body);
  let items = reader.items(kids(body));
  losses.paragraph = 0;
  guessHeadings(items, reader);
  const core = coreProperties(pkg, reader);
  items = titleBlock(items, builder, builder.meta, core("creator").split(/\s*;\s*/).filter(Boolean));
  doc.blocks = builder.build(items, { top: true, depth: 0 });
  properties(core, reader, builder.meta);
  losses.paragraph = 0;
  const extra: Record<string, unknown> = {};
  pageSetup(reader, extra);
  if (hasMacros(pkg)) losses.add("macro");
  builder.headingIds = () => assignHeadingIds(doc.blocks);
  builder.finish(doc.blocks);
  assignHeadingIds(doc.blocks);
  doc.meta = { ...builder.meta, ...(Object.keys(extra).length ? { extra } : {}) };
  losses.tell(diagnostics);
  return doc;
}
