/**
 * texwright library API.
 *
 *   const result = await convert({ input: "paper.md", to: "pdf", output: "paper.pdf" });
 *   if (!result.ok) console.error(result.diagnostics);
 *
 * Every function returns diagnostics instead of throwing for problems in the
 * document. Exceptions are reserved for programming errors.
 */

import { printedDate } from "./util/clock.js";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { basename, dirname, extname, join, resolve } from "node:path";
import { type Document, type Inline, type Meta, type Pos, emptyDocument, plainText, walkBlocks } from "./ast.js";
import { type Diagnostic, Diagnostics, type Fix, offsetToPos } from "./diagnostics.js";
import { applyFixes, closestFix } from "./fixes.js";
import { type Outline, buildOutline } from "./outline.js";
import { type ParseContext, fileContext, memoryContext } from "./parse/context.js";
import { settleCitations } from "./parse/docx/cites.js";
import { type DocxShell, parseDocx, readShell } from "./parse/docx/index.js";
import { parseJsonDocument } from "./parse/json.js";
import { parseLatex } from "./parse/latex.js";
import { parseMarkdown } from "./parse/markdown.js";
import { type BibSource, processCitations } from "./transform/citations.js";
import { liftImageAlt } from "./transform/imagealt.js";
import { type Numbering, allInlines, numberDocument } from "./transform/numbering.js";
import { liftMacros } from "./transform/math.js";
import { placeHtml } from "./transform/htmlplace.js";
import { convertRawLatex } from "./transform/rawlatex.js";
import { renderDocumentDiagrams } from "./transform/diagrams.js";
import { renderDocumentTikz } from "./transform/tikz.js";
import { isInside, listThemes, themeCss, withoutFontData } from "./write/assets.js";
import { type CitationOutput, type HtmlOptions, type WriteContext, writeHtml } from "./write/html.js";
import { writeMarkdown } from "./write/markdown.js";
import { type MediaFile, movePaths, takePictures } from "./write/pictures.js";
import { type LayoutOptions, documentLayout, dressOf, frontMatterLocator, withBrandLayout } from "./layoutopts.js";
import { type PdfInput, type PdfLayoutOptions, layoutPages, typesetPdfAside } from "./typeset/index.js";
import type { AnchorInfo } from "./layout/pagebuilder.js";
import { type RenderedPage, renderPages } from "./raster/index.js";
import { fitToPages } from "./fit.js";
import { frameBand, shipout } from "./layout/index.js";
import { lintDocument } from "./lint.js";
import { checkAccessibility } from "./quality/accessibility.js";
import { type Finding, findingOf } from "./quality/findings.js";
import { type QualityReport, type Strictness, buildReport, withoutEchoes } from "./quality/report.js";
import { type VisualResult, createVisualWriter } from "./quality/visual.js";
import { reportMistakes } from "./parse/mistakes.js";
import { outputProblem, writeAll } from "./util/output.js";
import { realPath } from "./util/paths.js";
import { noteRead } from "./util/reads.js";
import { type TextEncodingName, TextFileError, encodeText, noteEncoding, readIncluded, readTextFile } from "./util/textfile.js";
import { type Brand, DEFAULT_BRAND, documentBrand, listBrands } from "./brand.js";
import { isDeck, withoutNotes } from "./deck.js";
import { type DeckScene, buildDeck, checkDeck, deckPages, deckPdf } from "./slides/index.js";
import { writeDocx } from "./ooxml/docx/index.js";
import { ZipError } from "./ooxml/ziperror.js";
import { writePptx } from "./ooxml/pptx/index.js";

export type { Document, Block, Inline, Meta, Pos } from "./ast.js";
export type { Diagnostic, Severity } from "./diagnostics.js";
export { CODES, Diagnostics, type Fix, formatCompact } from "./diagnostics.js";
export { applyFixes } from "./fixes.js";
export type { RenderedPage } from "./raster/index.js";
export type { Finding, FindingPlace } from "./quality/findings.js";
export { type QualityReport, type ReportFinding, type Strictness, formatReport } from "./quality/report.js";
export { type Outline, type OutlineItem, formatOutline } from "./outline.js";
export { documentJsonSchema, diagnosticJsonSchema, qualityJsonSchema } from "./schema.js";
export { listBrands, listThemes };
export type { Brand } from "./brand.js";
export { type DocxShell, readShell };
export { writeMarkdown } from "./write/markdown.js";
export type { MediaFile } from "./write/pictures.js";

export type InputFormat = "markdown" | "latex" | "json" | "docx";
export type OutputFormat = "pdf" | "html" | "json" | "docx" | "pptx" | "md";

export interface ConvertOptions {
  /** Input file path. Use `source` instead to pass text. */
  input?: string;
  /** Input text. Relative paths (images, \input, bibliography) resolve against `baseDir`. */
  source?: string;
  /** Input bytes, for a Word file that is not on disk (`from: "docx"`). */
  bytes?: Uint8Array;
  /** In-memory files for `source` input (path -> text), e.g. a .bib file. */
  files?: Record<string, string>;
  baseDir?: string;
  /** Detected from the file extension when omitted (default markdown). */
  from?: InputFormat;
  to: OutputFormat;
  /** Output path. When omitted the result carries the bytes or text. */
  output?: string;

  /** Metadata overrides (applied over front matter / \title etc.). */
  meta?: Partial<Meta> & { titleText?: string; authorText?: string[]; dateText?: string };
  theme?: string;
  /** A brand: the name of a bundled one, or a brand file (src/brand.ts). Wins over the document's `brand`. */
  brand?: string;
  /** Folders brand files may also be read from, besides the document's own. */
  brandPaths?: string[];
  /**
   * For Word output: another Word file, by path or content, whose styles, theme, page setup, headers and
   * footers the new one takes. A document that was read from it gets its looks back this way.
   */
  template?: string | Uint8Array;
  /** Lay the document out as slides (PDF and previews). PowerPoint output always does. */
  slides?: boolean;
  /** Paths of extra stylesheets. */
  css?: string[];

  paper?: "letter" | "a4" | "a5" | "legal" | "b5";
  landscape?: boolean;
  margin?: string;
  /** Body size in points (LaTeX's 10pt, 11pt, 12pt); every size and skip of the theme scales with it. */
  fontSize?: number;
  /** Page limit: the layout is tightened (margins, then body size) until the PDF fits, within limits. */
  maxPages?: number;
  pageNumbers?: "center" | "right" | "none";
  header?: string;
  footer?: string;
  /** Fit wide tables, long tokens and page breaks without changing the text (LAY007 says what was done). Default on. */
  layoutRepair?: boolean;
  /** Tag the PDF: headings, lists, tables, figures and reading order for assistive technology. Default on. */
  tagged?: boolean;
  /** Margins and body size used where neither these options nor the document set them. */
  suggested?: { margin?: string; fontSize?: number };

  /** Allow remote images and stylesheets. Off by default. */
  allowNet?: boolean;
  /** Extra folders images may be read from. */
  allowPaths?: string[];
  /** Keep raw HTML unsanitized. Only for trusted input. */
  unsafeHtml?: boolean;
  /** Treat warnings as errors when deciding `ok`. */
  strict?: boolean;
}

/** Where a heading, figure, table, numbered equation or theorem landed in the PDF. */
export interface Placement {
  kind: "heading" | "figure" | "table" | "equation" | "theorem" | "algorithm";
  page: number;
  number?: string;
  label?: string;
  /** Heading text or the start of a caption. */
  text?: string;
  /** Source line. */
  line?: number;
}

export interface ConvertResult {
  ok: boolean;
  diagnostics: Diagnostic[];
  /** PDF and PowerPoint: the page or slide each heading, figure, table, numbered equation and theorem landed on. */
  placement?: Placement[];
  /** Path written, when `output` was given. */
  output?: string;
  /** The output itself when no path was given: string for html/json/md, bytes for pdf. */
  data?: string | Uint8Array;
  /** Markdown output: the pictures that go beside the text. Written with it when `output` was given, else held here. */
  media?: MediaFile[];
  /** The transformed document (numbers filled in). */
  document: Document;
  stats: { pages?: number; passes?: number; ms: number };
}

export function detectFormat(path: string | undefined): InputFormat {
  const ext = extname(path ?? "").toLowerCase();
  if ([".tex", ".latex", ".ltx", ".sty"].includes(ext)) return "latex";
  if (ext === ".json") return "json";
  if ([".docx", ".docm", ".dotx", ".dotm"].includes(ext)) return "docx";
  return "markdown";
}

function todayText(): string {
  // "October 8, 2026" in local time, as toLocaleDateString("en-US") writes it, by hand: that first starts up ICU, some 20 ms.
  const months = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  const d = printedDate();
  return `${months[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
}

function textToInlines(s: string): Inline[] {
  return [{ t: "Text", text: s }];
}

interface Prepared {
  doc: Document;
  ctx: ParseContext;
  numbering: Numbering;
  citations: CitationOutput;
  diagnostics: Diagnostics;
  baseDir: string;
  /** There is no document to go on with: the input could not be read, or a stage failed. The diagnostics say why. */
  failed?: boolean;
}

/** Parse and transform without writing anything. Shared by convert() and check(). */
function prepare(opts: Omit<ConvertOptions, "to"> & { to?: OutputFormat }): Prepared {
  if (opts.source === undefined && !opts.bytes && (!opts.input || opts.input === "-")) throw new Error("convert(): give `input` (a path) or `source` (text)");
  const diagnostics = new Diagnostics();
  try {
    return prepareSteps(opts, diagnostics);
  } catch (e) {
    reportFailure(e, "reading the document", diagnostics, opts.input);
    return nothing(fileContext(opts.input, diagnostics), diagnostics);
  }
}

/** Where the source names a bibliography file that is not there, and the file it probably means. */
function missingBibliography(name: string, source: string, ctx: ParseContext): Partial<BibSource> {
  const written = source.includes(name) ? name : name.replace(/\.bib$/, "");
  const at = source.indexOf(written);
  const pos = at >= 0 ? offsetToPos(source, at, ctx.file) : undefined;
  let near: string | undefined;
  try {
    const files = readdirSync(resolve(ctx.baseDir, dirname(name))).filter((f) => /\.(bib|json)$/i.test(f));
    near = files.length === 1 && /\.bib$/i.test(files[0]!) ? files[0] : closestFix(basename(name), files)?.replacement;
  } catch {
    // No such folder.
  }
  if (!near) return { pos };
  const replacement = written === name ? near : near.replace(/\.bib$/, "");
  return { pos, hint: `There is ${near} in that folder`, fix: { old: basename(written), new: replacement, safe: false, ...(pos ? { line: pos.line, col: pos.col } : {}) } };
}

/** What prepare() returns when there is nothing to go on with. */
function nothing(ctx: ParseContext, diagnostics: Diagnostics): Prepared {
  return { doc: emptyDocument(), ctx, numbering: { labels: new Map(), ids: new Set() }, citations: { rendered: new WeakMap(), bibliography: [] }, diagnostics, baseDir: ctx.baseDir, failed: true };
}

/** The stack trace of an unexpected exception, for whoever asks with TEXWRIGHT_DEBUG=1. */
function trace(e: unknown): void {
  if (process.env.TEXWRIGHT_DEBUG) process.stderr.write(`${(e as Error)?.stack ?? String(e)}\n`);
}

/**
 * An exception no stage should raise, as a diagnostic: the caller gets a code and a plain sentence,
 * never a stack trace. TEXWRIGHT_DEBUG=1 prints the trace to stderr.
 */
function reportFailure(e: unknown, doing: string, diagnostics: Diagnostics, file?: string): void {
  trace(e);
  const where = file ? { file } : undefined;
  if (e instanceof RangeError && /call stack/i.test(e.message)) {
    diagnostics.add("LTX003", `The document nests too deeply (thousands of levels); texwright stopped while ${doing}`, where, { hint: "Look for a long run of unclosed {, > or \\begin" });
    return;
  }
  const what = String((e as Error)?.message ?? e).split("\n")[0]!.slice(0, 200);
  diagnostics.add("INT001", `texwright failed while ${doing}: ${what}`, where, {
    hint: "This is a bug in texwright, not in your document. Please report it with the input; taking out the last thing you added usually gets past it",
  });
}

function prepareSteps(opts: Omit<ConvertOptions, "to"> & { to?: OutputFormat }, diagnostics: Diagnostics): Prepared {
  let text: string;
  let ctx: ParseContext;
  const fileName = opts.input && opts.input !== "-" ? opts.input : undefined;
  const from = opts.from ?? (opts.bytes ? "docx" : detectFormat(fileName));
  let bytes: Uint8Array | undefined;
  if (from === "docx" && (fileName || opts.bytes)) {
    // Not text: nothing in it is decoded, fixed or quoted in a message.
    text = "";
    ctx = fileContext(fileName, diagnostics);
    ctx.baseDir = resolve(opts.baseDir ?? ctx.baseDir);
    bytes = opts.bytes ?? readWordFile(fileName!, diagnostics);
    if (!bytes) return nothing(ctx, diagnostics);
  } else if (opts.source !== undefined) {
    text = opts.source;
    ctx = opts.files ? memoryContext(opts.files, fileName, diagnostics) : fileContext(undefined, diagnostics);
    ctx.baseDir = resolve(opts.baseDir ?? (fileName ? dirname(fileName) : process.cwd()));
    if (!opts.files) {
      const base = ctx.baseDir;
      ctx.readFile = (p) => readIncluded(resolve(base, p), p, diagnostics);
    }
  } else {
    ctx = fileContext(fileName, diagnostics);
    try {
      noteRead(fileName!);
      const read = readTextFile(fileName!);
      noteEncoding(read, fileName!, diagnostics);
      text = read.text;
    } catch (e) {
      if (!(e instanceof TextFileError)) throw e;
      diagnostics.add("IO001", `Cannot read input file: ${fileName} (${e.message})`, { file: fileName }, { hint: e.hint });
      return nothing(ctx, diagnostics);
    }
  }
  if (!opts.files) {
    // \input, \include and bibliography files: same folder rule as images.
    const roots = [ctx.baseDir, ...(opts.allowPaths ?? []).map((p) => resolve(p))];
    const read = ctx.readFile;
    const base = ctx.baseDir;
    const where = ctx.file ? { file: ctx.file } : undefined;
    ctx.readFile = (p) => {
      if (!isInside(resolve(base, p), roots)) {
        diagnostics.add("IO002", `Not reading "${p}": it is outside the document folder`, where, {
          hint: "Move the file next to the document, or pass --allow-path <folder>",
        });
        return undefined;
      }
      noteRead(resolve(base, p));
      return read(p);
    };
  }
  text = text.replace(/^﻿/, "");
  // Text given directly has no name; it is kept under "" so that front matter problems still get their line.
  diagnostics.registerSource(ctx.file ?? "", text);

  const source = text;
  const doc = guardDepth(
    () => (from === "docx" ? (bytes ? parseDocx(bytes, ctx) : notText(diagnostics)) : from === "latex" ? parseLatex(source, ctx) : from === "json" ? parseJsonDocument(source, ctx) : parseMarkdown(source, ctx)),
    diagnostics,
    ctx.file,
  );

  diagnostics.setDocument(source, ctx.file);
  if (from !== "json" && from !== "docx") reportMistakes(source, from, doc, diagnostics, ctx.file);

  applyMetaOverrides(doc, opts.meta, diagnostics);
  if (opts.to !== "md" && plainText(doc.meta.date).trim().toLowerCase() === "today") doc.meta.date = textToInlines(todayText());
  if (from === "latex") doc.meta.numberSections ??= true;
  doc.meta.macros = normalizeMacros(doc.meta.macros);
  liftHeaderIncludes(doc, diagnostics);
  liftImageAlt(doc);
  if (from === "docx") settleCitations(doc, diagnostics);

  // As Markdown a document stays what its author wrote: diagrams as text, references and citations by name.
  if (opts.to !== "md" || from === "latex") guardDepth(() => convertRawLatex(doc, ctx), diagnostics, ctx.file);
  if (opts.to === "md") return { ...nothing(ctx, diagnostics), doc, failed: false };
  // The web page keeps its tags, and the Word writer reads them itself.
  if (opts.to !== "html" && opts.to !== "docx") placeHtml(doc);
  // Read only when there is a chart to color; problems with the brand are reported once.
  renderDocumentDiagrams(doc, diagnostics, ctx.file, () => brandOf(doc, ctx, opts)?.colors.chart, (path) => ctx.readFile(path));
  renderDocumentTikz(doc, diagnostics, ctx.file, (path) => ctx.readFile(path));
  const numbering = numberDocument(doc, diagnostics);

  const bibNames = doc.meta.bibliography ?? [];
  const sources = bibNames.map((name): BibSource => {
    const found = ctx.readFile(name);
    return found === undefined ? { name, text: undefined, ...missingBibliography(name, source, ctx) } : { name, text: found };
  });
  const citations = processCitations(doc, sources, diagnostics);
  lintDocument(doc, diagnostics);
  if (doc.blocks.every((b) => b.t === "RawBlock" && /^\s*(<!--[\s\S]*?-->\s*)*$/.test(b.text)) && !doc.meta.title && !doc.meta.abstract?.length && !diagnostics.hasErrors()) {
    diagnostics.add("IO006", "The document is empty: there is nothing to typeset", ctx.file ? { file: ctx.file } : undefined, { hint: text.trim() ? "It holds only settings, comments or definitions; add some text" : "The source has no text; was it saved?" });
  }
  return { doc, ctx, numbering, citations, diagnostics, baseDir: ctx.baseDir };
}

const MAX_WORD_FILE = 256 * 1024 * 1024;

function readWordFile(path: string, diagnostics: Diagnostics): Uint8Array | undefined {
  try {
    noteRead(path);
    if (statSync(path).size > MAX_WORD_FILE) {
      diagnostics.add("DOCX001", "The Word file can't be read: it is larger than 256 MB", { file: path });
      return undefined;
    }
    return readFileSync(path);
  } catch {
    diagnostics.add("IO001", `Cannot read input file: ${path}`, { file: path });
    return undefined;
  }
}

function notText(diagnostics: Diagnostics): Document {
  diagnostics.add("DOCX001", "A Word file is not text; give its path (`input`) or its content (`bytes`)");
  return emptyDocument();
}

/**
 * Run a parsing step; if the input nests so deeply that the parser runs out of
 * stack, report it instead of crashing and continue with an empty document.
 */
function guardDepth<T>(fn: () => T, diagnostics: Diagnostics, file: string | undefined): T {
  try {
    return fn();
  } catch (e) {
    if (!(e instanceof RangeError && /call stack/i.test(e.message))) throw e;
    diagnostics.add("LTX003", "The document nests too deeply to parse (thousands of levels of braces, lists or environments)", file ? { file } : undefined, {
      hint: "Look for a long run of unclosed { or \\begin",
    });
    return emptyDocument() as T;
  }
}

/**
 * Apply metadata given on the command line or through the API. Values may
 * arrive as plain strings (-M title=x) or already in document form; each
 * field is converted to the shape the document model needs, and anything
 * that cannot be is reported (OPT001) instead of being stored as is.
 */
function applyMetaOverrides(doc: Document, meta: ConvertOptions["meta"], diagnostics: Diagnostics): void {
  if (!meta) return;
  const { titleText, authorText, dateText, ...rest } = meta;
  let affiliation: unknown;
  const m = doc.meta;
  const bad = (key: string, expected: string) => diagnostics.add("OPT001", `Metadata "${key}" ${expected}`, undefined, { hint: `The value given with --meta (or the meta option) for "${key}" is ignored` });
  const inlines = (v: unknown): Inline[] | undefined =>
    typeof v === "string" || typeof v === "number" ? textToInlines(String(v)) : Array.isArray(v) && v.every((x) => x && typeof x === "object" && "t" in x) ? (v as Inline[]) : undefined;
  const strings = (v: unknown): string[] | undefined =>
    typeof v === "string" ? v.split(",").map((s) => s.trim()).filter(Boolean) : Array.isArray(v) && v.every((x) => typeof x === "string") ? (v as string[]) : undefined;
  for (const [key, value] of Object.entries(rest)) {
    if (value === undefined) continue;
    switch (key) {
      case "title":
      case "subtitle":
      case "date": {
        const v = inlines(value);
        if (v) m[key] = v;
        else bad(key, "must be text");
        break;
      }
      case "author": {
        const list = Array.isArray(value) && value.every((x) => typeof x === "string") ? (value as string[]) : typeof value === "string" ? [value] : undefined;
        if (list) m.author = list.map(textToInlines);
        else if (Array.isArray(value) && value.every((x) => inlines(x))) m.author = value as Inline[][];
        else bad(key, "must be a name or a list of names");
        break;
      }
      case "abstract":
        if (typeof value === "string") m.abstract = [{ t: "Para", content: textToInlines(value) }];
        else if (Array.isArray(value)) m.abstract = value as Document["meta"]["abstract"];
        else bad(key, "must be text");
        break;
      case "keywords":
      case "bibliography": {
        const v = strings(value);
        if (v) m[key] = v;
        else bad(key, "must be a list of strings");
        break;
      }
      case "toc":
      case "numberSections":
        if (typeof value === "boolean") m[key] = value;
        else bad(key, "must be true or false");
        break;
      case "tocDepth":
        if (typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 6) m.tocDepth = value;
        else bad(key, "must be a whole number from 1 to 6");
        break;
      case "numberWithin":
        if (value === 0 || value === 1) m.numberWithin = value;
        else bad(key, "must be 0 or 1");
        break;
      case "numberWithinFor":
        if (Array.isArray(value) && value.every((v) => typeof v === "string")) m.numberWithinFor = value.slice(0, 50) as string[];
        else bad(key, "must be a list of counter names");
        break;
      case "citationStyle":
        if (value === "numeric" || value === "author-year") m.citationStyle = value;
        else bad(key, 'must be "numeric" or "author-year"');
        break;
      case "pageTitle":
        if (typeof value === "string") m.pageTitle = value;
        else bad(key, "must be text");
        break;
      case "lang":
        if (typeof value === "string") m.lang = value;
        else bad(key, "must be a language tag such as en");
        break;
      case "macros":
        if (value && typeof value === "object" && !Array.isArray(value) && Object.values(value).every((x) => typeof x === "string")) m.macros = { ...(m.macros ?? {}), ...(value as Record<string, string>) };
        else bad(key, "must map macro names to definitions");
        break;
      case "affiliation":
        affiliation = value;
        break;
      default:
        (m.extra ??= {})[key] = value;
    }
  }
  if (titleText !== undefined) m.title = textToInlines(titleText);
  if (authorText !== undefined) m.author = authorText.map(textToInlines);
  if (dateText !== undefined) m.date = textToInlines(dateText);
  // After the authors are final: one text for all of them, or one entry (or null) per author.
  if (affiliation !== undefined) {
    const authors = m.author ?? [];
    if (typeof affiliation === "string") m.affiliation = authors.map(() => textToInlines(affiliation as string));
    else if (Array.isArray(affiliation) && affiliation.every((a) => a === null || inlines(a))) {
      m.affiliation = authors.map((_, k) => {
        const a = (affiliation as unknown[])[k];
        return a === null || a === undefined ? null : inlines(a)!;
      });
    } else bad("affiliation", "must be text, or a list with one entry (or null) per author");
  }
}

/** Definitions in pandoc's header-includes (\newcommand, \DeclareMathOperator, ...) become document macros; the rest is ignored. */
function liftHeaderIncludes(doc: Document, diagnostics: Diagnostics): void {
  const raw = doc.meta.extra?.["header-includes"];
  const parts = typeof raw === "string" ? [raw] : Array.isArray(raw) ? raw : [];
  for (const part of parts) if (typeof part === "string") liftMacros(part, (doc.meta.macros ??= {}), diagnostics);
}

function normalizeMacros(macros: Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(macros ?? {})) out[k.startsWith("\\") ? k : `\\${k}`] = v;
  return out;
}

/** Layout given as options (CLI flags, MCP arguments); the document fills in the rest. */
function layoutOptions(opts: Omit<ConvertOptions, "to" | "output">): LayoutOptions {
  return {
    theme: opts.theme,
    paper: opts.paper,
    landscape: opts.landscape,
    margin: opts.margin,
    pageNumbers: opts.pageNumbers,
    header: opts.header,
    footer: opts.footer,
    fontSize: opts.fontSize,
    maxPages: opts.maxPages,
    layoutRepair: opts.layoutRepair,
    tagged: opts.tagged,
    suggested: opts.suggested,
  };
}

interface Look {
  brand: Brand;
  branded?: Brand;
  layout: LayoutOptions;
}
const looks = new WeakMap<object, Look>();

const brands = new WeakMap<Document, Brand>();

/** The brand a document asks for, read once per run; undefined when it asks for none. */
function brandOf(doc: Document, ctx: ParseContext, opts: Omit<ConvertOptions, "to" | "output">): Brand | undefined {
  let brand = brands.get(doc);
  if (!brand) {
    const images = { baseDir: ctx.baseDir, allowPaths: opts.allowPaths ?? [], allowNet: false, embed: false };
    brand = documentBrand(opts.brand, doc.meta, images, ctx.diagnostics, frontMatterLocator(ctx.diagnostics, ctx.file), opts.brandPaths, opts.theme ?? (typeof doc.meta.extra?.theme === "string" ? doc.meta.extra.theme.trim() : undefined));
    brands.set(doc, brand);
  }
  return brand === DEFAULT_BRAND ? undefined : brand;
}

/** The document's brand and page layout, read once per run; `branded` only when a brand was asked for. */
function lookOf(p: ReturnType<typeof prepare>, opts: Omit<ConvertOptions, "to" | "output">): Look {
  const known = looks.get(p);
  if (known) return known;
  const { doc, diagnostics } = p;
  const locate = frontMatterLocator(diagnostics, p.ctx.file);
  const branded = brandOf(doc, p.ctx, opts);
  const brand = branded ?? DEFAULT_BRAND;
  const layout = documentLayout(layoutOptions(opts), doc.meta, diagnostics, locate);
  const look: Look = { brand, branded, layout: branded ? withBrandLayout(layout, branded.document) : layout };
  looks.set(p, look);
  return look;
}

function htmlOptions(opts: ConvertOptions, baseDir: string, diagnostics: Diagnostics): HtmlOptions {
  const theme = opts.theme ?? "article";
  if (!themeCss(theme)) {
    diagnostics.add("OPT001", `Unknown theme "${theme}"; using article`, undefined, { hint: `Themes: ${listThemes().join(", ")}` });
  }
  const extraCss: string[] = [];
  for (const path of opts.css ?? []) {
    try {
      noteRead(path);
      extraCss.push(readTextFile(resolve(path)).text);
    } catch (e) {
      if (!(e instanceof TextFileError)) throw e;
      diagnostics.add("IO001", `Cannot read stylesheet ${path} (${e.message})`, undefined, { hint: e.hint });
    }
  }
  return {
    theme: themeCss(theme) ? theme : "article",
    extraCss,
    images: { baseDir, allowPaths: opts.allowPaths ?? [], allowNet: !!opts.allowNet, embed: true },
    unsafeHtml: !!opts.unsafeHtml,
  };
}

/** Parse, transform and validate a document without producing output. */
/** What is where in a document: headings, figures, tables, equations, theorems, listings and citations, with lines. */
export function outline(opts: Omit<ConvertOptions, "to" | "output">): { ok: boolean; outline: Outline; diagnostics: Diagnostic[] } {
  const p = prepare(opts);
  return { ok: !p.diagnostics.hasErrors(opts.strict), outline: buildOutline(p.doc), diagnostics: p.diagnostics.sorted() };
}

export interface FixReport {
  ok: boolean;
  /** Fixes written to files, each with the file it changed. */
  applied: Fix[];
  /** Safe fixes that could not be placed (the text was not found where the diagnostic points), or that were taken back. */
  skipped: Fix[];
  /** Fixes taken back because the document checked worse with them (also listed in `skipped`). */
  reverted: Fix[];
  /** Diagnostics after fixing, from a fresh check. */
  diagnostics: Diagnostic[];
}

/** A report of broken structure: unbalanced braces, \left, environments, front matter. */
function isStructural(d: Diagnostic): boolean {
  if (d.code === "LTX003" || d.code === "YAML001" || d.code === "MD001" || d.code === "LTX002") return true;
  return d.code === "MATH001" && /Unclosed|no matching|without a matching|ended by/.test(d.message);
}

/** Errors and warnings in a check result. */
function badness(ds: readonly Diagnostic[]): [number, number] {
  let e = 0;
  let w = 0;
  for (const d of ds) {
    if (d.severity === "error") e++;
    else if (d.severity === "warning") w++;
  }
  return [e, w];
}

/**
 * Check a document file, apply every safe fix (typos in labels, citation keys, commands, image
 * names and option values; missing closers; broken front matter) to the files they point into, and
 * check again, until nothing more applies. A round of fixes after which the document has more
 * problems (errors and warnings together) than before is taken back, so fixing never makes a document
 * worse. Only the input file and files in its folder (or the allowed folders) are written.
 */
export function fixDocument(opts: Omit<ConvertOptions, "to" | "output">): FixReport {
  if (!opts.input) throw new Error("fixDocument needs an input file (fixes are written back to it)");
  // Fixes are edits to text. A Word file is only read.
  if ((opts.from ?? detectFormat(opts.input)) === "docx") {
    const { ok, diagnostics } = check(opts);
    return { ok, applied: [], skipped: [], reverted: [], diagnostics };
  }
  const input = resolve(opts.input);
  const roots = [dirname(input), ...(opts.allowPaths ?? []).map((p) => resolve(p))];
  const applied: Fix[] = [];
  const reverted: Fix[] = [];
  let skipped: Fix[] = [];
  let report = check(opts);
  // Some problems are reported once per name (an unknown command used five times), and a fix can
  // uncover the next problem (an inner environment closed shows the outer one open): repeat while
  // safe fixes keep applying.
  for (let pass = 0; pass < 12; pass++) {
    const byFile = new Map<string, Fix[]>();
    // A missing closer or broken front matter skews everything after it (labels swallowed into a
    // formula look undefined), so while such fixes remain they go alone, and the near-miss fixes for
    // names wait for a check of the repaired structure.
    const structural = report.diagnostics.some((d) => d.fix?.safe && isStructural(d));
    for (const d of report.diagnostics) {
      if (!d.fix?.safe || (structural && !isStructural(d))) continue;
      // Positions name the input as it was given, and \input files as written (relative to the document's folder).
      const f = d.fix.file;
      const target = !f || resolve(f) === input ? input : resolve(dirname(input), f);
      byFile.set(target, [...(byFile.get(target) ?? []), d.fix]);
    }
    const written = new Map<string, Uint8Array>();
    const changed: [string, Uint8Array][] = [];
    const round: Fix[] = [];
    skipped = [];
    for (const [file, fixes] of byFile) {
      if (file !== input && !isInside(file, roots)) {
        skipped.push(...fixes);
        continue;
      }
      let read: { text: string; encoding: TextEncodingName };
      try {
        read = readTextFile(file);
      } catch {
        skipped.push(...fixes);
        continue;
      }
      const res = applyFixes(read.text, fixes);
      if (res.applied.length) {
        // Back in the encoding the file came in; a fix it has no letters for is left to the author.
        const bytes = encodeText(res.text, read.encoding);
        const old = encodeText(read.text, read.encoding);
        if (!bytes || !old) {
          skipped.push(...fixes);
          continue;
        }
        written.set(file, old);
        changed.push([file, bytes]);
      }
      round.push(...res.applied.map((f) => ({ ...f, file })));
      skipped.push(...res.skipped);
    }
    if (!round.length) break;
    try {
      writeAll(changed);
    } catch (e) {
      const why = outputProblem(e);
      if (!why) throw e;
      skipped.push(...round);
      return { ok: false, applied, skipped, reverted, diagnostics: [...report.diagnostics, { code: "IO004", severity: "error", message: `The fixes were not saved: ${why.message}`, ...(why.hint ? { hint: why.hint } : {}) }] };
    }
    const next = check(opts);
    const [e0, w0] = badness(report.diagnostics);
    const [e1, w1] = badness(next.diagnostics);
    if (e1 + w1 > e0 + w0) {
      writeAll([...written]);
      reverted.push(...round);
      skipped.push(...round);
      break;
    }
    applied.push(...round);
    report = next;
  }
  return { ok: report.ok, applied, skipped, reverted, diagnostics: report.diagnostics };
}

export function check(opts: Omit<ConvertOptions, "to" | "output">): { ok: boolean; diagnostics: Diagnostic[]; document: Document } {
  const p = prepare(opts);
  if (p.failed) return { ok: false, diagnostics: p.diagnostics.sorted(), document: p.doc };
  // Writing HTML once typesets every formula and resolves every image, which is where those errors surface.
  // The text is thrown away, so what only the output needs is left out: images are found and checked but
  // not read and encoded, and the bundled fonts are not converted to WOFF. Neither raises diagnostics.
  const wctx: WriteContext = { doc: p.doc, numbering: p.numbering, citations: p.citations, macros: p.doc.meta.macros ?? {}, diagnostics: p.diagnostics, mathCache: new WeakMap() };
  try {
    const { layout, branded } = lookOf(p, opts);
    const html = { ...htmlOptions({ ...opts, theme: layout.theme, to: "html" }, p.baseDir, p.diagnostics), brand: branded, dress: dressOf(layout) };
    const images = { ...html.images, embed: false };
    // Slides are laid out instead: what overflows or collides is only known then.
    if (wantsDeck(opts, p.doc)) deck(wctx, images, lookOf(p, opts));
    else withoutFontData(() => writeHtml({ ...wctx, doc: withoutNotes(p.doc) }, { ...html, images }));
  } catch (e) {
    reportFailure(e, "checking the document", p.diagnostics, p.ctx.file);
  }
  return { ok: !p.diagnostics.hasErrors(opts.strict), diagnostics: p.diagnostics.sorted(), document: p.doc };
}

export async function convert(opts: ConvertOptions): Promise<ConvertResult> {
  const started = Date.now();
  const p = prepare(opts);
  const { doc, diagnostics } = p;
  const stats: ConvertResult["stats"] = { ms: 0 };
  let data: string | Uint8Array | undefined;
  let placement: Placement[] | undefined;
  if (p.failed) return { ok: false, diagnostics: diagnostics.sorted(), document: doc, stats: { ms: Date.now() - started } };

  let media: MediaFile[] = [];

  if (opts.to === "html" || opts.to === "json") {
    allInlines(doc, (i) => {
      if (i.t === "Ref" && i.style === "page") diagnostics.add("REF004", `Page reference to "${i.label}" has a number only in PDF, Word and PowerPoint output`, i.pos, { hint: "HTML has no pages; refer to the section or figure instead" });
    });
  }
  if (opts.to === "json") {
    data = `${JSON.stringify(doc, null, 2)}\n`;
  } else if (opts.to === "md") {
    const word = !!opts.bytes || (opts.from ?? detectFormat(opts.input)) === "docx";
    if (opts.output) movePaths(doc, p.baseDir, dirname(resolve(opts.output)));
    media = takePictures(doc, opts.output ? `${basename(opts.output).replace(/\.[^.]+$/, "")}-media` : "media");
    // sx! The source and the result may be one file: x.md to x.md would replace what the person wrote.
    if (opts.output && opts.input && sameFile(opts.output, opts.input)) diagnostics.add("IO001", "The output would replace the input; give another name with -o", { file: opts.input });
    else data = writeMarkdown(doc, { quotes: word ? "plain" : "exact", lost: (what) => diagnostics.add("LTX007", `Markdown can't hold ${what}; it was left out`) });
  } else {
    const wctx: WriteContext = { doc, numbering: p.numbering, citations: p.citations, macros: doc.meta.macros ?? {}, diagnostics, mathCache: new WeakMap() };
    const { layout, brand, branded } = lookOf(p, opts);
    const base = htmlOptions({ ...opts, theme: layout.theme }, p.baseDir, diagnostics);
    if (opts.to === "html") {
      try {
        data = writeHtml({ ...wctx, doc: withoutNotes(doc) }, { ...base, brand: branded, dress: dressOf(layout), footer: layout.footer });
      } catch (e) {
        reportFailure(e, "writing HTML", diagnostics, p.ctx.file);
      }
    } else if (opts.to === "docx" || opts.to === "pptx" || wantsDeck(opts, doc)) {
      try {
        const images = { ...base.images, embed: false };
        if (opts.to === "docx") {
          const template = templateOf(opts, doc, p.ctx);
          // Without the looks that were asked for the file would only be wrong.
          if (template || opts.template === undefined) data = writeDocx({ ...wctx, doc: withoutNotes(doc) }, { images, brand, layout, template });
        }
        else {
          const scene = deck(wctx, images, lookOf(p, opts));
          data = opts.to === "pptx" ? writePptx(scene, wctx) : deckPdf(scene, wctx);
          stats.pages = scene.slides.length;
          placement = deckPlacements(doc, scene);
        }
      } catch (e) {
        trace(e);
        diagnostics.add(opts.to === "pdf" ? "PDF001" : "OFF001", `The ${opts.to === "docx" ? "Word file" : opts.to === "pptx" ? "PowerPoint file" : "PDF"} could not be written: ${(e as Error).message.split("\n")[0]}`, undefined, { hint: "Please report this with the input file" });
      }
    } else {
      try {
        const { input, pdfLayout } = pdfSetup(p, opts);
        const pdf = await typesetPdfAside(input, pdfLayout);
        data = pdf.bytes;
        stats.pages = pdf.pageCount;
        stats.passes = pdf.passes;
        placement = placements(doc, pdf.anchors);
      } catch (e) {
        trace(e);
        diagnostics.add("PDF001", `The PDF could not be written: ${(e as Error).message.split("\n")[0]}`, undefined, { hint: "Please report this with the input file" });
      }
    }
  }

  let output: string | undefined;
  if (data !== undefined && opts.output) {
    const folder = dirname(resolve(opts.output));
    // sx! The media folder may be there already, as a link to somewhere else.
    const inside = media.every((f) => isInside(join(folder, f.path), [folder]));
    if (!inside) diagnostics.add("IO002", `Not writing the pictures: ${dirname(media[0]!.path)} is a link that leads out of the output's folder`);
    try {
      writeAll([[opts.output, data], ...(inside ? media : []).map((f): [string, Uint8Array] => [join(folder, f.path), f.data])]);
      output = resolve(opts.output);
    } catch (e) {
      const why = outputProblem(e);
      if (!why) throw e;
      diagnostics.add("IO004", why.message, undefined, { hint: why.hint });
    }
    data = undefined;
  }
  stats.ms = Date.now() - started;
  const ok = !diagnostics.hasErrors(opts.strict) && (output !== undefined || data !== undefined);
  return { ok, diagnostics: diagnostics.sorted(), output, data, document: doc, stats, ...(placement ? { placement } : {}), ...(media.length ? { media } : {}) };
}

/** The Word file to write into, read; undefined, and reported, when it can't be. */
function templateOf(opts: ConvertOptions, doc: Document, ctx: ParseContext): DocxShell | undefined {
  const { diagnostics } = ctx;
  const { template } = opts;
  if (template === undefined) return undefined;
  const file = typeof template === "string" ? template : undefined;
  if (file && opts.output && sameFile(opts.output, file)) {
    diagnostics.add("IO001", "The output would replace the template; give another name with -o", { file });
    return undefined;
  }
  const bytes = typeof template === "string" ? readWordFile(template, diagnostics) : template;
  if (!bytes) return undefined;
  try {
    const shell = readShell(bytes);
    // Its page is the page. Front matter that came from it says the same; what was changed since is not followed, and that is said.
    const theirs = parseDocx(bytes, { diagnostics: new Diagnostics() }).meta.extra ?? {};
    const ours = doc.meta.extra ?? {};
    const locate = frontMatterLocator(diagnostics, ctx.file);
    const changed = ["papersize", "landscape", "margin", "header", "footer", "fontsize", "page-numbers"].filter((k) => ours[k] !== undefined && ours[k] !== false && String(ours[k]) !== String(theirs[k] ?? ""));
    if (changed.length) diagnostics.add("OFF002", `The template decides the page, its header and its footer, so ${changed.join(", ")} in the front matter ${changed.length > 1 ? "are" : "is"} not used`, locate(changed[0]!), { hint: "Change it in the template, or write without --template" });
    return shell;
  } catch (e) {
    if (!(e instanceof ZipError || e instanceof RangeError)) throw e;
    diagnostics.add("DOCX001", `The template can't be read: ${e instanceof ZipError ? e.message : "it nests too deeply or holds too much"}`, file ? { file } : undefined, { hint: "Give a Word file (.docx or .dotx) without a password" });
    return undefined;
  }
}

const sameFile = (a: string, b: string): boolean => {
  try {
    const [x, y] = [realPath(a), realPath(b)];
    return x === y || (process.platform === "win32" && x.toLowerCase() === y.toLowerCase());
  } catch {
    return false;
  }
};

/** Slides for PDF and previews: asked for by the caller, or by the document. */
function wantsDeck(opts: { slides?: boolean }, doc: Document): boolean {
  return opts.slides ?? isDeck(doc);
}

/** The document as laid-out slides, checked. */
function deck(ctx: WriteContext, images: HtmlOptions["images"], look: Look): DeckScene {
  // The document's own `footer:` goes on its slides as it does on its pages.
  const footer = look.layout.footer;
  const brand = footer ? { ...look.brand, slides: { ...look.brand.slides, footer } } : look.brand;
  const scene = buildDeck(ctx, { images, brand });
  checkDeck(scene, ctx.diagnostics);
  return scene;
}

/** placements(), with slides for pages. */
function deckPlacements(doc: Document, scene: DeckScene): Placement[] {
  const at = new Map<string, AnchorInfo>();
  for (const s of scene.slides) for (const id of s.anchors) if (!at.has(id)) at.set(id, { page: s.number } as AnchorInfo);
  return placements(doc, at);
}

/** The typesetter's input and page layout for a prepared document, fitted to max-pages when asked. */
function pdfSetup(p: ReturnType<typeof prepare>, opts: Omit<ConvertOptions, "to" | "output">): { input: PdfInput; pdfLayout: PdfLayoutOptions } {
  const { doc, diagnostics } = p;
  const { layout, branded } = lookOf(p, opts);
  const base = htmlOptions({ ...opts, to: "pdf", theme: layout.theme }, p.baseDir, diagnostics);
  const input: PdfInput = { doc: withoutNotes(doc), numbering: p.numbering, citations: p.citations, macros: doc.meta.macros ?? {}, diagnostics };
  let pdfLayout: PdfLayoutOptions = {
    theme: base.theme,
    paper: layout.paper ?? "letter",
    landscape: !!layout.landscape,
    margin: layout.margin ?? "1in",
    pageNumbers: layout.pageNumbers,
    header: layout.header,
    footer: layout.footer,
    fontSize: layout.fontSize,
    ...(branded ? { brand: branded } : {}),
    dress: dressOf(layout),
    layoutRepair: layout.layoutRepair,
    tagged: layout.tagged,
    images: { ...base.images, embed: false },
  };
  if (layout.maxPages) pdfLayout = fitToPages(input, pdfLayout, layout.maxPages, diagnostics);
  return { input, pdfLayout };
}

/** Where headings, figures, tables, numbered equations and theorems landed, in document order. */
function placements(doc: Document, anchors: ReadonlyMap<string, AnchorInfo>): Placement[] {
  const out: Placement[] = [];
  const add = (kind: Placement["kind"], b: { id?: string; number?: string; label?: string; pos?: Pos }, text?: Inline[]) => {
    const at = b.id ? anchors.get(b.id) : undefined;
    if (!at) return;
    const pl: Placement = { kind, page: at.page };
    if (b.number) pl.number = b.number;
    if (b.label) pl.label = b.label;
    const t = text ? plainText(text).trim() : "";
    if (t) pl.text = t.length > 60 ? `${t.slice(0, 59)}…` : t;
    if (b.pos?.line) pl.line = b.pos.line;
    out.push(pl);
  };
  walkBlocks(doc.blocks, (b) => {
    if (b.t === "Heading") add("heading", b, b.content);
    else if (b.t === "Figure") add(b.attr?.classes?.includes("algorithm") ? "algorithm" : "figure", b, b.caption);
    else if (b.t === "Table") add("table", b, b.caption);
    else if (b.t === "MathBlock" && b.number) add("equation", b);
    else if (b.t === "Theorem" && b.kind !== "proof") add("theorem", b, b.title);
  });
  return out;
}

export interface PreviewOptions extends Omit<ConvertOptions, "to" | "output"> {
  /** Pixels per inch (default 100). */
  dpi?: number;
  /** 1-based pages to draw (default all). */
  pages?: number[];
}

export interface PreviewResult {
  ok: boolean;
  diagnostics: Diagnostic[];
  pageCount: number;
  /** The pages drawn, as PNG. */
  pages: RenderedPage[];
  /** The page each heading, figure, table, equation and theorem landed on. */
  placement: Placement[];
}

/**
 * The PDF's pages as PNG images, drawn by texwright's own rasterizer from
 * exactly the layout the PDF would have: for looking at the result.
 */
export function preview(opts: PreviewOptions): PreviewResult {
  const p = prepare(opts);
  const { doc, diagnostics } = p;
  let pageCount = 0;
  let pages: RenderedPage[] = [];
  let placement: Placement[] = [];
  if (p.failed) return { ok: false, diagnostics: diagnostics.sorted(), pageCount, pages, placement };
  try {
    if (wantsDeck(opts, doc)) {
      const wctx: WriteContext = { doc, numbering: p.numbering, citations: p.citations, macros: doc.meta.macros ?? {}, diagnostics, mathCache: new WeakMap() };
      const images = { baseDir: p.baseDir, allowPaths: opts.allowPaths ?? [], allowNet: !!opts.allowNet, embed: false };
      const scene = deck(wctx, images, lookOf(p, opts));
      const r = deckPages(scene, wctx, { dpi: opts.dpi, pages: opts.pages });
      for (const w of r.warnings) diagnostics.add("PREV001", w);
      return { ok: !diagnostics.hasErrors(opts.strict) && r.pages.length > 0, diagnostics: diagnostics.sorted(), pageCount: scene.slides.length, pages: r.pages, placement: deckPlacements(doc, scene) };
    }
    const { input, pdfLayout } = pdfSetup(p, opts);
    const r = renderPages(input, pdfLayout, { dpi: opts.dpi, pages: opts.pages });
    pageCount = r.pageCount;
    pages = r.pages;
    placement = placements(doc, r.anchors);
    for (const w of r.warnings) diagnostics.add("PREV001", w);
  } catch (e) {
    if (e instanceof RangeError && /dpi/i.test(e.message)) diagnostics.add("OPT001", e.message);
    else {
      trace(e);
      diagnostics.add("PDF001", `The pages could not be drawn: ${(e as Error).message.split("\n")[0]}`, undefined, { hint: "Please report this with the input file" });
    }
  }
  return { ok: !diagnostics.hasErrors(opts.strict) && pages.length > 0, diagnostics: diagnostics.sorted(), pageCount, pages, placement };
}

export interface QualityOptions extends Omit<ConvertOptions, "to" | "output"> {
  /** What passes: draft (no errors), standard (no errors, 80 points; the default) or strict (no errors or warnings). */
  strictness?: Strictness;
  /** Draw the pages and check the pixels too (default true). */
  visual?: boolean;
  /** Findings from other checkers, reported and scored with the rest. */
  findings?: Finding[];
}

/** Every check there is, in one report: see src/quality/report.ts for its shape and its arithmetic. */
export function quality(opts: QualityOptions): QualityReport {
  const p = prepare(opts);
  const { doc, diagnostics } = p;
  let laid: ReturnType<typeof layoutPages> | undefined;
  let visual: VisualResult | undefined;
  let slides: QualityReport["pages"] | undefined;
  const isSlides = wantsDeck(opts, doc);
  try {
    if (isSlides) {
      const wctx: WriteContext = { doc, numbering: p.numbering, citations: p.citations, macros: doc.meta.macros ?? {}, diagnostics, mathCache: new WeakMap() };
      const images = { baseDir: p.baseDir, allowPaths: opts.allowPaths ?? [], allowNet: !!opts.allowNet, embed: false };
      const scene = deck(wctx, images, lookOf(p, opts));
      slides = scene.slides.map((s) => ({ page: s.number, width: scene.width, height: scene.height, findings: [] }));
    } else {
      const { input, pdfLayout } = pdfSetup(p, opts);
      const writer = createVisualWriter();
      laid = layoutPages(input, pdfLayout, writer, { elements: true });
      if (opts.visual !== false) {
        const { pages, ship } = laid;
        writer.look(pages.length, (n) => ({ pageWidth: pages[n - 1]!.pageWidth ?? ship.pageWidth, pageHeight: pages[n - 1]!.pageHeight ?? ship.pageHeight, margins: pages[n - 1]!.margins ?? ship.margins, head: ship.head, leftover: n > 1 && !pages[n - 2]!.ended, ...(ship.frame ? { border: frameBand(pages[n - 1]!.margins ?? ship.margins, !!ship.frame.double) } : {}) }));
        shipout(writer, pages, ship);
        visual = writer.result();
      }
    }
  } catch (e) {
    diagnostics.add("PDF001", `The pages could not be laid out: ${(e as Error).message.split("\n")[0]}`, undefined, { hint: "Please report this with the input file" });
  }
  checkAccessibility(doc, diagnostics, laid?.inspection);
  const found = diagnostics.sorted().map(findingOf);
  return buildReport({
    doc,
    kind: isSlides ? "slides" : "pages",
    file: opts.input && opts.input !== "-" ? opts.input : undefined,
    strictness: opts.strictness ?? "standard",
    findings: [...found, ...withoutEchoes(visual?.findings ?? [], found), ...(opts.findings ?? [])],
    pages: slides ?? (laid?.pages ?? []).map((pg) => ({ page: pg.number, width: pg.pageWidth ?? laid!.ship.pageWidth, height: pg.pageHeight ?? laid!.ship.pageHeight })),
    elements: laid?.inspection.elements ?? [],
    sizes: laid?.inspection.sizes,
    visual,
    laidOut: !!(laid || slides),
    labels: p.numbering.labels.size,
    bibliography: p.citations.bibliography.length,
  });
}

/** The format a file name asks for by its ending ("report.docx" is Word), or undefined when the ending says nothing. */
export function formatOfFile(path: string): OutputFormat | undefined {
  const ext = extname(path).toLowerCase().slice(1);
  return ext === "htm" ? "html" : ext === "markdown" ? "md" : (["pdf", "html", "json", "docx", "pptx", "md"] as const).find((f) => f === ext);
}

/** Default output path: the input name with the output extension. */
export function defaultOutput(input: string | undefined, to: OutputFormat): string {
  const ext = `.${to}`;
  if (!input || input === "-") return `document${ext}`;
  const base = basename(input, extname(input));
  return resolve(dirname(input), base + ext);
}
