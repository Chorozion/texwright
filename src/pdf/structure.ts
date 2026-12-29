/**
 * The structure tree of a tagged PDF (ISO 32000-1, 14.7 and 14.8): what every
 * piece of content is, in reading order, for screen readers, text reflow and
 * conversion. Elements appear in the tree in the order they were first drawn.
 *
 * sx: no PDF/UA identification is written. The parts are here (tags, language,
 * title, alternate text where the document gives it, artifacts), but formulas in
 * a line are read letter by letter and no validator has judged the files.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import type { StructNode } from "../layout/tags.js";
import { writeNameTree } from "./navigation.js";
import { type ObjectTable, num, ref, textString } from "./serialize.js";

interface Entry {
  node: StructNode;
  n: number;
  parent: number;
  /** Child elements by object number, marked content by page and number, annotations by object number and page. */
  kids: ({ element: number } | { page: number; mcid: number } | { annot: number; page: number })[];
}

export class StructureTree {
  private readonly entries = new Map<StructNode, Entry>();
  private root = 0;
  private document: Entry | undefined;
  /** The parent tree: for each page its elements by MCID, then one per annotation. */
  private readonly parents: string[] = [];

  constructor(
    private readonly t: ObjectTable,
    private readonly pageNums: readonly number[],
  ) {}

  private entry(node: StructNode): Entry {
    let e = this.entries.get(node);
    if (e) return e;
    if (!this.document) {
      this.root = this.t.alloc();
      this.document = { node: { role: "Document" }, n: this.t.alloc(), parent: this.root, kids: [] };
      // Annotations are numbered after the pages.
      while (this.parents.length < this.pageNums.length) this.parents.push("[]");
    }
    const parent = node.up ? this.entry(node.up) : this.document;
    e = { node, n: this.t.alloc(), parent: parent.n, kids: [] };
    parent.kids.push({ element: e.n });
    this.entries.set(node, e);
    return e;
  }

  /** Takes in a page's marked content; gives the page dictionary's entries. */
  page(index: number, marked: readonly StructNode[]): string {
    if (!marked.length) return "";
    const refs = marked.map((node, mcid) => {
      const e = this.entry(node);
      e.kids.push({ page: index, mcid });
      return ref(e.n);
    });
    this.parents[index] = `[${refs.join(" ")}]`;
    return ` /StructParents ${index} /Tabs /S`;
  }

  /** Puts a link annotation under its element; gives the annotation's entries. */
  annotation(node: StructNode, annot: number, page: number, says: string): string {
    const e = this.entry(node);
    e.kids.push({ annot, page });
    this.parents.push(ref(e.n));
    return ` /StructParent ${this.parents.length - 1} /Contents ${textString(says)}`;
  }

  /** Writes the tree; gives the catalog's entries ("" for an untagged document). */
  finish(): string {
    const { t, document } = this;
    if (!document) return "";
    const ids: [Uint8Array, string][] = [];
    for (const e of [document, ...this.entries.values()]) {
      const { node } = e;
      let dict = `<</S /${node.role} /P ${ref(e.parent)}`;
      const home = e.kids.find((k) => "page" in k)?.page;
      if (home !== undefined) dict += ` /Pg ${ref(this.pageNums[home]!)}`;
      const kids = e.kids.map((k) => {
        if ("element" in k) return ref(k.element);
        const pg = k.page === home ? "" : ` /Pg ${ref(this.pageNums[k.page]!)}`;
        if ("annot" in k) return `<</Type /OBJR${pg} /Obj ${ref(k.annot)}>>`;
        return pg ? `<</Type /MCR${pg} /MCID ${k.mcid}>>` : String(k.mcid);
      });
      dict += ` /K ${kids.length === 1 ? kids[0] : `[${kids.join(" ")}]`}`;
      if (node.alt) dict += ` /Alt ${textString(node.alt)}`;
      if (node.id) {
        const id = Buffer.from(node.id, "utf8");
        dict += ` /ID <${id.toString("hex")}>`;
        ids.push([id, ref(e.n)]);
      }
      const attributes: string[] = [];
      if (node.role === "TH" || node.colspan || node.rowspan) {
        attributes.push(`<</O /Table${node.role === "TH" ? ` /Scope /${node.scope === "row" ? "Row" : "Column"}` : ""}${node.colspan ? ` /ColSpan ${node.colspan}` : ""}${node.rowspan ? ` /RowSpan ${node.rowspan}` : ""}>>`);
      }
      if (node.numbering) attributes.push(`<</O /List /ListNumbering /${node.numbering}>>`);
      if (node.bbox) attributes.push(`<</O /Layout /BBox [${node.bbox.map(num).join(" ")}]>>`);
      if (attributes.length) dict += ` /A ${attributes.length === 1 ? attributes[0] : `[${attributes.join(" ")}]`}`;
      t.set(e.n, `${dict}>>`);
    }
    const parentTree = t.alloc();
    t.set(parentTree, `<< /Nums [${this.parents.map((p, i) => `${i} ${p}`).join(" ")}] >>`);
    t.set(
      this.root,
      `<< /Type /StructTreeRoot /K ${ref(document.n)} /ParentTree ${ref(parentTree)} /ParentTreeNextKey ${this.parents.length} /RoleMap << /Title /P >>${ids.length ? ` /IDTree ${ref(writeNameTree(t, ids))}` : ""} >>`,
    );
    return ` /MarkInfo << /Marked true >> /StructTreeRoot ${ref(this.root)}`;
  }
}
