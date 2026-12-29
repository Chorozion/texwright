/**
 * What a Word file holds that the tree does not, counted by kind while
 * reading and told once each: how many, and where the first one was. There are
 * no lines in a Word file, so "where" is the paragraph's number and the
 * heading above it.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import type { Diagnostics } from "../../diagnostics.js";

/** [code, one of them, several of them, hint] */
type Kind = ["DOCX002" | "DOCX003", string, string, string?];

const KINDS = {
  comment: ["DOCX002", "comment was left out", "comments were left out"],
  textBox: ["DOCX002", "text box became ordinary text", "text boxes became ordinary text", "Their words follow the paragraph they were anchored to"],
  smartArt: ["DOCX002", "SmartArt graphic was left out; its words are kept as a list", "SmartArt graphics were left out; their words are kept as lists", "Draw it again as a ```mermaid block"],
  object: ["DOCX002", "embedded object was left out", "embedded objects were left out", "Only the picture Word shows for an object is kept"],
  shape: ["DOCX002", "drawn shape was left out", "drawn shapes were left out"],
  macro: ["DOCX002", "macro project was left out", "macro projects were left out"],
  picture: ["DOCX002", "picture is in a format that can't be shown here", "pictures are in formats that can't be shown here", "EMF, WMF and TIFF pictures: save them as PNG in Word (right-click, Save as Picture)"],
  linked: ["DOCX002", "picture is linked, not stored in the file, and was not fetched", "pictures are linked, not stored in the file, and were not fetched"],
  missing: ["DOCX002", "picture is missing from the file", "pictures are missing from the file"],
  heavy: ["DOCX002", "picture was left out: the pictures of this file are too large together", "pictures were left out: the pictures of this file are too large together"],
  cropped: ["DOCX002", "cropped picture is shown whole", "cropped pictures are shown whole"],
  hidden: ["DOCX002", "piece of hidden text was left out", "pieces of hidden text were left out"],
  citation: ["DOCX002", "citation of a reference manager is now plain text", "citations of a reference manager are now plain text", "Texwright reads .bib files: export the library and cite with [@key]"],
  index: ["DOCX002", "index entry was left out", "index entries were left out"],
  lists: ["DOCX002", "list of figures or tables was left out", "lists of figures or tables were left out"],
  nested: ["DOCX002", "table inside a table became lines of text", "tables inside tables became lines of text"],
  cell: ["DOCX002", "list, chart or code block inside a table cell became lines of text", "lists, charts or code blocks inside table cells became lines of text"],
  cells: ["DOCX002", "table was cut: it has more cells than can be read", "tables were cut: they have more cells than can be read"],
  chart: ["DOCX002", "chart of a kind that has no equivalent became a table of its numbers", "charts of kinds that have no equivalent became tables of their numbers"],
  noChart: ["DOCX002", "chart could not be read", "charts could not be read"],
  math: ["DOCX002", "part of a formula has no equivalent; its content was kept", "parts of formulas have no equivalent; their content was kept"],
  columns: ["DOCX002", "section in columns is now one column", "sections in columns are now one column"],
  section: ["DOCX002", "section has a page setup of its own; the document has one", "sections have a page setup of their own; the document has one"],
  header: ["DOCX002", "header or footer was more than a line of text and was left out", "headers and footers were more than a line of text and were left out", "To keep them when writing Word again, give the original as the template"],
  ruby: ["DOCX002", "reading aid above characters (ruby) was left out", "reading aids above characters (ruby) were left out"],
  damaged: ["DOCX002", "part of the file is damaged and was left out", "parts of the file are damaged and were left out"],
  unknown: ["DOCX002", "piece this reader doesn't know was left out", "pieces this reader doesn't know were left out"],
  note: ["DOCX002", "footnote inside a footnote was put in parentheses", "footnotes inside footnotes were put in parentheses"],
  tracked: ["DOCX003", "tracked change was read as accepted", "tracked changes were read as accepted"],
  endnote: ["DOCX003", "endnote is now a footnote", "endnotes are now footnotes"],
  mono: ["DOCX003", "piece of text in a typewriter face was read as code", "pieces of text in a typewriter face were read as code"],
  boldHeading: ["DOCX003", "short bold paragraph was read as a heading: the file uses no heading styles", "short bold paragraphs were read as headings: the file uses no heading styles", "Check the levels; in Word, the styles Heading 1, 2, 3 say what is a heading"],
  typedNumber: ["DOCX003", "caption had its number typed by hand; it is counted now", "captions had their numbers typed by hand; they are counted now", "Text that mentions them by number is unchanged"],
  box: ["DOCX003", "table with a single cell was read as a box around its text", "tables with a single cell were read as boxes around their text"],
  size: ["DOCX003", "paper size has no name here; the nearest is used", "paper sizes have no name here; the nearest is used"],
} satisfies Record<string, Kind>;

export type LossKind = keyof typeof KINDS;

export class Losses {
  private readonly found = new Map<LossKind, { count: number; where?: string; details: string[] }>();
  /** Set by the reader as it goes. */
  paragraph = 0;
  heading = "";

  /** `detail` names the thing, for the few kinds where that helps. */
  add(kind: LossKind, detail?: string, count = 1): void {
    let f = this.found.get(kind);
    if (!f) this.found.set(kind, (f = { count: 0, details: [], ...(this.paragraph ? { where: this.where() } : {}) }));
    f.count += count;
    if (detail && f.details.length < 4 && !f.details.includes(detail)) f.details.push(detail);
  }

  where(): string {
    return `paragraph ${this.paragraph}${this.heading ? `, under "${this.heading.length > 50 ? `${this.heading.slice(0, 50)}...` : this.heading}"` : ""}`;
  }

  tell(diagnostics: Diagnostics): void {
    for (const [kind, f] of this.found) {
      const [code, one, several, hint] = KINDS[kind] as Kind;
      const at = f.where ? ` (${f.count > 1 ? "the first at " : ""}${f.where})` : "";
      diagnostics.add(code, `${f.count === 1 ? `1 ${one}` : `${f.count.toLocaleString("en-US")} ${several}`}${f.details.length ? `: ${f.details.join(", ")}` : ""}${at}`, undefined, hint ? { hint } : undefined);
    }
  }
}
