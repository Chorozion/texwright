/**
 * Writes into another Word file's clothes: `--template original.docx`. The text comes from the
 * document; styles, theme, lists, headers, footers, page setup and settings come from the template,
 * which src/parse/docx/shell.ts has read.
 *
 * The writer works as always, with its own style names. Here each of them becomes the template's style
 * that means the same, and the ones the template lacks are added to its styles, based on
 * its own and with its theme's colors and typefaces.
 *
 * It keeps nothing of the template's text, and it does not merge: what the document says about page,
 * header and footer is not used.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import type { DocxShell, ShellPart } from "../../parse/docx/shell.js";
import type { Role } from "../../parse/docx/styles.js";
import { xmlAttr, xmlText } from "../xml.js";
import type { ListNumbering } from "./numbering.js";
import type { Rels } from "./parts.js";
import type { StyleDef, Styles } from "./styles.js";

/** The writer's paragraph styles and what the reader calls them, where the names may differ. */
const ROLES: Record<string, [Role, number?]> = {
  Title: ["title"],
  Subtitle: ["subtitle"],
  Author: ["author"],
  Affiliation: ["affiliation"],
  Date: ["date"],
  AbstractTitle: ["abstractTitle"],
  Abstract: ["abstract"],
  Keywords: ["keywords"],
  Quote: ["quote"],
  SourceCode: ["code"],
  Caption: ["caption"],
  Subcaption: ["subcaption"],
  Figure: ["figure"],
  ListParagraph: ["list"],
  ListContinue: ["listContinue"],
  DefinitionTerm: ["term"],
  Definition: ["definition"],
  HorizontalRule: ["rule"],
  TOCHeading: ["tocTitle"],
  Bibliography: ["bibliography"],
  Algorithm: ["algorithm"],
  Heading1: ["heading", 1],
  Heading2: ["heading", 2],
  Heading3: ["heading", 3],
  Heading4: ["heading", 4],
  Heading5: ["heading", 5],
  Heading6: ["heading", 6],
};
/** Looks of the writer's own that a template without them does not need: the text is right as it stands. */
const PLAIN = new Set(["CaptionLabel", "SectionNumber", "FirstParagraph"]);

const STYLE_REF = /<w:(pStyle|rStyle|tblStyle) w:val="([^"]*)"\/>/g;

export class Template {
  /** The writer's style ids, lower case, to the template's; "" for none at all. */
  private readonly to = new Map<string, string>();
  private readonly added: StyleDef[] = [];
  private readonly defs: Map<string, StyleDef>;
  private readonly taken: Set<string>;

  constructor(
    private readonly shell: DocxShell,
    private readonly styles: Styles,
  ) {
    this.defs = new Map(styles.defs.map((d) => [d.id, d]));
    this.taken = new Set(shell.styleIds);
  }

  private find(d: StyleDef): string | undefined {
    const { shell } = this;
    const type = d.type ?? "paragraph";
    if (d.id === "Normal") return shell.defaultStyle ?? "";
    if (d.id === "DefaultParagraphFont") return shell.styleNamed("character", d.name) ?? "";
    if (d.id === "TableNormal") return shell.styleNamed("table", d.name) ?? "";
    if (shell.table && (d.id === "DocumentTable" || d.id === "DocumentTablePlain")) return shell.table.style;
    if (shell.table && d.id === "TableText") return shell.table.cell ?? shell.defaultStyle ?? "";
    const named = shell.styleNamed(type, d.name);
    if (named !== undefined) return named;
    const role = ROLES[d.id];
    if (role) return shell.styleId(role[0], role[1]);
    const toc = /^TOC(\d)$/.exec(d.id);
    if (toc) return shell.styleNamed("paragraph", `contents ${toc[1]}`);
    if (d.id === "InlineCode") return shell.charId("code");
    if (d.id === "Hyperlink") return shell.charId("link");
    if (d.id === "FootnoteText") return shell.styleNamed("paragraph", "footnote");
    return PLAIN.has(d.id) ? "" : undefined;
  }

  /** The template's id for one of the writer's styles; the style is added when it has none. */
  private id(own: string): string {
    const known = this.to.get(own);
    if (known !== undefined) return known;
    const d = this.defs.get(own);
    if (!d) return own;
    let id = this.find(d);
    if (id === undefined) {
      id = own;
      for (let k = 2; this.taken.has(id.toLowerCase()); k++) id = `${own}${k}`;
      this.taken.add(id.toLowerCase());
      this.to.set(own, id);
      const based = d.based === undefined ? "" : this.id(d.based);
      const { font, color, ...run } = d.r ?? {};
      const themed = this.shell.hasTheme;
      this.added.push({
        ...d,
        id,
        builtin: d.builtin,
        based: based || undefined,
        next: d.next === undefined ? undefined : this.to.get(d.next) || (d.next === "Normal" && this.shell.defaultStyle) || undefined,
        link: undefined,
        // sx: Without a theme these would fall back to another typeface than the rest of the text.
        ...(d.r ? { r: { ...run, ...(font && (themed || !/^(major|minor)$/.test(font)) ? { font } : {}), ...(color ? { color } : {}) } } : {}),
      });
    }
    this.to.set(own, id);
    return id;
  }

  /** Document or footnote XML with the template's styles. */
  dress(xml: string): string {
    const { bodyStyle, defaultStyle } = this.shell;
    const usual = !bodyStyle || bodyStyle === defaultStyle;
    const out = xml.replace(STYLE_REF, (_, kind: string, own: string) => {
      const id = this.id(own);
      return !id || (usual && kind === "pStyle" && id === defaultStyle) ? "" : `<w:${kind} w:val="${xmlAttr(id)}"/>`;
    }).replace(/<w:([pr])Pr><\/w:\1Pr>/g, "");
    return this.plain(this.words(usual ? out : this.running(out)));
  }

  /** sx: Theme colors in a file without a theme are Office's blue and orange; the colors beside them are meant. */
  private plain(xml: string): string {
    return this.shell.hasTheme ? xml : xml.replace(/ w:theme(?:Color|Fill)="\w+"/g, "");
  }

  /** The words of the template's captions, before the numbers Word counts and in references to them. */
  private words(xml: string): string {
    const { figure = "Figure", table = "Table" } = this.shell.labels;
    if (figure === "Figure" && table === "Table") return xml;
    const word = (own: string) => xmlText(own === "Figure" ? figure : table);
    const to = (s: string) => s.replace(/>(Figure|Table)(?=\s*<\/w:t>)/g, (_, own: string) => `>${word(own)}`);
    return xml
      .replace(/(>)(Figure|Table)( <\/w:t><\/w:r><w:r>(?:<w:rPr>(?:(?!<\/w:rPr>).){0,400}<\/w:rPr>)?<w:fldChar w:fldCharType="begin"\/>)/g, (_, a: string, own: string, b: string) => a + word(own) + b)
      .replace(/<w:tag w:val="ref:auto"\/>(?:(?!<\/w:sdt>).){0,2000}/g, to);
  }

  private running(xml: string): string {
    const { bodyStyle } = this.shell;
    // Running text has no style with the writer, and one of its own in files from LibreOffice and others.
    const style = `<w:pStyle w:val="${xmlAttr(bodyStyle!)}"/>`;
    return xml.replace(/<w:p>(<w:pPr>(<w:pStyle )?)?/g, (all, props: string | undefined, has: string | undefined) => (has ? all : props ? `<w:p><w:pPr>${style}` : `<w:p><w:pPr>${style}</w:pPr>`));
  }

  /** The template's parts with the styles and lists of this document added; relationships go into `rels`. */
  parts(rels: Rels, lists: ListNumbering): { parts: ShellPart[]; section: string; has(kind: string): boolean } {
    const { shell } = this;
    // By these two the reader knows a file of ours, whose bookmarks and tags mean something (src/parse/docx/styles.ts).
    this.id("TableSpacer");
    this.id("LayoutGrid");
    const ids = new Map<string, string>();
    const kinds = new Map<string, string>();
    for (const r of shell.rels) {
      ids.set(r.id, rels.addPart(r.type, r.target));
      kinds.set(r.type.replace(/^.*\//, ""), r.target.toLowerCase());
    }
    const parts = shell.parts.map((p) => {
      const name = p.name.toLowerCase();
      if (name === kinds.get("styles")) return { ...p, bytes: insert(p.bytes, [{ xml: this.plain(this.added.map((d) => this.styles.style(d)).join("")) }]) };
      if (name === kinds.get("numbering")) return { ...p, bytes: insert(p.bytes, [{ before: /<(?:[\w.-]+:)?(num|numIdMacAtCleanup)[\s>/]/, xml: lists.definitions }, { before: /<(?:[\w.-]+:)?numIdMacAtCleanup[\s>/]/, xml: lists.uses }]) };
      return p;
    });
    const spaces = Object.entries(shell.namespaces).map(([k, v]) => ` ${k}="${xmlAttr(v)}"`);
    const section = (shell.section ?? "").replace(/^<[^\s/>]+/, (tag) => tag + spaces.filter((s) => !shell.section!.slice(0, shell.section!.indexOf(">")).includes(s.slice(0, s.indexOf("=") + 1))).join(""));
    return { parts, section: section.replace(/((?:header|footer)Reference\b[^>]*?:id=")([^"]*)"/g, (_, before: string, id: string) => `${before}${ids.get(id) ?? id}"`), has: (kind) => kinds.has(kind) };
  }
}

/** Puts XML of ours into a part: before the first match, or at the end of its root element. */
function insert(bytes: Uint8Array, what: { before?: RegExp; xml: string }[]): Uint8Array {
  let text = new TextDecoder().decode(bytes);
  for (const { before, xml } of what) {
    if (!xml) continue;
    const at = before ? text.search(before) : -1;
    const close = text.lastIndexOf("</");
    // An empty root, "<w:numbering ... />", has no end tag to stand before.
    const alone = close < 0 ? /<([\w:.-]+)([^<>]*)\/>\s*$/.exec(text) : null;
    if (alone) text = `${text.slice(0, alone.index)}<${alone[1]}${alone[2]}>${xml}</${alone[1]}>`;
    else if (at >= 0) text = text.slice(0, at) + xml + text.slice(at);
    else text = text.slice(0, close) + xml + text.slice(close);
  }
  // Ours is written with the prefix w:, which a part may leave undeclared.
  if (!/\sxmlns:w\s*=/.test(text)) text = text.replace(/<(?![?!])([\w:.-]+)/, '<$1 xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"');
  return new TextEncoder().encode(text);
}
