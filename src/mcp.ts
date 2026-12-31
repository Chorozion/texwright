/**
 * MCP server: lets an AI agent render, check and inspect documents.
 *
 * Tools:
 *   render_document  source or path -> PDF/HTML/JSON file, with diagnostics
 *   check_document   source or path -> diagnostics only (fast), many with an applicable fix
 *   fix_document     path -> applies the safe fixes to the files, then checks again
 *   repair_document  path -> applies every safe fix to a fixed point, renders if clean, short report
 *   quality_report   source or path -> score, pass or fail, and every finding with its page and box
 *   outline_document source or path -> headings, figures, tables, equations, citations, with lines
 *   new_document     kind -> a complete starter document (paper, report, cv, ...), optionally written to a file
 *   import_brand     a company's PowerPoint or Word template -> a brand file and its logo
 *   preview_page     source or path, pages -> PNG images of those PDF pages, and the page each heading,
 *                    figure and table landed on
 *   get_schema       JSON Schema of the document tree, for agents that emit JSON
 *   get_guide        the writing guide (Markdown and LaTeX syntax, diagnostics, workflow)
 *
 * Every result is JSON text with `ok`, the diagnostics (stable codes, line,
 * column, hint) and, for render, the output path. Agents are expected to
 * read the diagnostics, fix the source and call again.
 *
 * Safety: the server only reads and writes inside its workspace root (the
 * folder it was started in, or --root), and every request runs in its own
 * worker thread with a time limit, so one hostile document can neither reach
 * other files nor stall the server.
 *
 * Protocol: the Model Context Protocol's stdio transport, implemented here
 * without an SDK. Messages are JSON-RPC 2.0 objects, one per line. The server
 * answers `initialize` (negotiating 2025-06-18, 2025-03-26 or 2024-11-05),
 * `ping`, `tools/list` and `tools/call`; accepts and ignores notifications
 * (`notifications/initialized`, `notifications/cancelled`, ...); and replies
 * with the standard errors: -32700 for text that isn't JSON, -32600 for a
 * malformed message, -32601 for an unknown method, -32602 for bad params.
 * Batches (JSON arrays) are handled when the client negotiated 2025-03-26,
 * the one version that had them, and refused otherwise.
 */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmdirSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import { type ConvertOptions, type OutputFormat, defaultOutput, documentJsonSchema, formatCompact, formatOfFile, formatOutline, formatReport, listThemes } from "./index.js";
import { type IsolatedResult, runIsolated, warmUpIsolated } from "./isolate.js";
import { TEMPLATES, template } from "./templates.js";
import { outputProblem, writeAll, writeOutput } from "./util/output.js";
import { type JsonSchema, validate } from "./util/validate.js";
import { isInside, isInsideLexically, packageRoot } from "./write/assets.js";

export interface McpOptions {
  /** Folder the server may read from and write to. Default: the current directory. */
  root?: string;
  /** Per-request time limit in milliseconds. Default 120 s. */
  timeoutMs?: number;
  allowNet?: boolean;
  /** For a server whose callers can't open its files (src/server.ts): makes a rendered file downloadable and returns its address. */
  publish?: (file: string) => string;
}

/** Protocol versions this server speaks, newest first. */
export const PROTOCOL_VERSIONS: readonly string[] = ["2025-06-18", "2025-03-26", "2024-11-05"];
const LATEST_PROTOCOL_VERSION = PROTOCOL_VERSIONS[0]!;
const BATCH_PROTOCOL_VERSION = "2025-03-26";

/** JSON-RPC 2.0 error codes. */
export const RPC_ERRORS = {
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
} as const;

/** Longest accepted message line, in characters. */
const MAX_MESSAGE = 64 * 1024 * 1024;

type RequestId = string | number;
type JsonRpcResponse = { jsonrpc: "2.0"; id: RequestId | null; result: unknown } | { jsonrpc: "2.0"; id: RequestId | null; error: { code: number; message: string } };

interface ToolResult {
  content: ({ type: "text"; text: string } | { type: "image"; data: string; mimeType: string })[];
  isError?: boolean;
}

interface ToolAnnotations {
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

interface Tool {
  name: string;
  title: string;
  description: string;
  inputSchema: JsonSchema;
  annotations: ToolAnnotations;
  /** `signal` aborts when the client cancels the request. */
  run(args: Record<string, unknown>, signal?: AbortSignal): Promise<ToolResult>;
}

/** A transport-independent MCP server: feed it lines (or parsed messages), write back what it returns. */
export interface McpServer {
  /** Handle one line of input; resolves to the reply line (without the newline), or undefined when there is nothing to send. */
  handleLine(line: string): Promise<string | undefined>;
  /** Handle one parsed message or batch; resolves to the reply, or undefined. */
  handleMessage(message: unknown): Promise<unknown>;
  /** The protocol version agreed in `initialize`, if any. */
  readonly protocolVersion: string | undefined;
}

class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}

class PathError extends Error {}
/** A call that cannot be carried out as given; the message says what to pass instead. */
class ArgumentError extends Error {}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function json(value: unknown, isError = false): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }], isError };
}

function pathFailure(message: string): ToolResult {
  return json({ ok: false, diagnostics: [{ code: "PATH001", severity: "error", message, hint: "Use paths inside the folder the texwright MCP server was started in (or its --root)" }] }, true);
}

function serverVersion(): string {
  try {
    return String(JSON.parse(readFileSync(join(packageRoot(), "package.json"), "utf8")).version);
  } catch {
    return "0.0.0";
  }
}

// ------------------------------------------------------------------ tool arguments

/** What a host tells its model about this server before any tool is looked at. */
const INSTRUCTIONS = [
  "texwright turns text you write into finished files: PDF, Word (.docx), PowerPoint (.pptx) and web pages.",
  "Use it when someone wants a report, paper, letter, memo, proposal, résumé or CV, invoice, price list, menu, certificate, flyer, newsletter, event program, handout or slide deck as a file; charts drawn from numbers or from a CSV file; or a Markdown, LaTeX or Word file converted, restyled or fixed.",
  "To convert a file that exists (notes.md to notes.docx), one call of render_document with `path` and `output_path` is all it takes: headings, nested lists, tables, code, pictures and footnotes come across with Word's own styles.",
  "It needs no browser, LaTeX, Office, pandoc or Python library.",
  "How: new_document gives a starting text for the closest kind. Write the Markdown to a file, then call repair_document with `path` and `output_path`: it fixes what is safe, renders, and says what is left. preview_page shows the pages.",
  "The look is set in front matter, not in code: theme (article, modern, compact, elegant), colors, title-align, heading-align, heading-rule, frame, margins, fonts. `::: columns` sets blocks side by side, `\\hfill` and `\\dotfill` push text to the right margin, `[words]{size=40pt color=accent}` sets words large or in color, `\\vfill` moves what follows to the foot of the page, and a ```chart block with `data: sales.csv` draws a file. On slides, `::: stats`, `::: cards` and `::: steps` around a list draw large figures, cards and numbered steps as editable shapes, and `## Heading {.dark}` makes a dark slide; new_document with kind pitch shows them. get_guide with short: true has the syntax on one page.",
  "It does not edit spreadsheets, photos or existing PDFs.",
].join("\n");

const TO: JsonSchema = { type: "string", enum: ["pdf", "html", "docx", "pptx", "json", "md"], description: "Output format; without it, the ending of `output_path` decides (report.docx is Word), else pdf. docx is Word, pptx is PowerPoint; both with native, editable content. md is Markdown: how to edit a Word file (path report.docx, to md, edit, then to docx); its pictures go in a folder beside it" };

const INPUT_PROPERTIES: Record<string, JsonSchema> = {
  source: { type: "string", description: "Document text. Give this or `path`." },
  path: { type: "string", description: "Path of a .md, .tex, .json or .docx file inside the workspace. Give this or `source`." },
  format: { type: "string", enum: ["markdown", "latex", "json", "docx"], description: "Input format (docx only with `path`); inferred from the path extension, default markdown" },
  base_dir: { type: "string", description: "Folder inside the workspace that images, \\input files and bibliographies resolve against when using `source`" },
  files: { type: "object", additionalProperties: { type: "string" }, description: 'In-memory files for `source` input, e.g. {"refs.bib": "@article{...}"}' },
  bibliography: { type: "array", items: { type: "string" }, description: "Bibliography files (.bib or CSL-JSON), relative to the document" },
  citation_style: { type: "string", enum: ["numeric", "author-year"] },
  brand: { type: "string", description: "Company look for every output: the name of a brand file (acme for acme.yaml or brands/acme.yaml), its path, or a bundled brand (slate, forest)" },
  slides: { type: "boolean", description: "Lay the document out as slides (pptx always does); ## headings start slides, ::: notes holds speaker notes" },
  strict: { type: "boolean", description: "Treat warnings as errors" },
  compact: { type: "boolean", description: "Return diagnostics as one line each (file:line:col severity code message | hint | fix) to save tokens" },
};

const RENDER_PROPERTIES: Record<string, JsonSchema> = {
  ...INPUT_PROPERTIES,
  to: TO,
  output_path: { type: "string", description: "Where to write the result, inside the workspace; default next to `path`, or a fresh temporary folder for `source`" },
  theme: { type: "string", enum: ["article", "modern", "compact", "elegant"] },
  template: { type: "string", description: "For Word output: a .docx or .dotx in the workspace whose styles, page setup, headers and footers the result keeps. Give the original when writing an edited document back" },
  toc: { type: "boolean" },
  number_sections: { type: "boolean" },
  title: { type: "string" },
  paper: { type: "string", enum: ["letter", "a4", "a5", "legal", "b5"] },
  max_pages: { type: "integer", minimum: 1, description: "Tighten margins, then the body size, until the PDF fits in this many pages" },
};

interface InputArgs {
  source?: string;
  path?: string;
  format?: "markdown" | "latex" | "json" | "docx";
  base_dir?: string;
  files?: Record<string, string>;
  bibliography?: string[];
  citation_style?: "numeric" | "author-year";
  brand?: string;
  slides?: boolean;
  strict?: boolean;
  compact?: boolean;
}

interface RenderArgs extends InputArgs {
  to?: OutputFormat;
  output_path?: string;
  theme?: "article" | "modern" | "compact" | "elegant";
  template?: string;
  toc?: boolean;
  number_sections?: boolean;
  title?: string;
  paper?: "letter" | "a4" | "a5" | "legal" | "b5";
  max_pages?: number;
}

/**
 * The output format of a call: `to`, else what the ending of `output_path` says, else PDF. A file whose
 * name promises one format and holds another opens in nothing, so the two may not disagree.
 */
function outputFormat(args: { to?: OutputFormat; output_path?: string }): OutputFormat {
  const ending = args.output_path ? extname(args.output_path) : "";
  const named = args.output_path ? formatOfFile(args.output_path) : undefined;
  if (args.to && named && named !== args.to) throw new ArgumentError(`\`output_path\` ends in "${ending}" but \`to\` is "${args.to}": give the file the ending .${args.to}, or leave \`to\` out`);
  if (!args.to && !named && /^\.(?:doc|dotx?|docm|odt|rtf|ppt|ppsx?|pptm|odp|txt|tex|epub|xlsx?|png|jpe?g|svg)$/i.test(ending)) throw new ArgumentError(`"${ending}" files are not an output format. \`output_path\` can end in .pdf, .docx, .pptx, .html, .md or .json`);
  return args.to ?? named ?? "pdf";
}

/** Other names models give the arguments, without case, "_" and "-". */
const ARGUMENT_ALIASES: Record<string, string[]> = {
  content: ["source"],
  text: ["source"],
  markdown: ["source"],
  latex: ["source"],
  document: ["source"],
  body: ["source"],
  file: ["path"],
  filename: ["path"],
  filepath: ["path"],
  input: ["path", "source"],
  inputpath: ["path"],
  documentpath: ["path"],
  output: ["output_path", "path"],
  out: ["output_path"],
  outputfile: ["output_path"],
  outputpath: ["output_path"],
  outputformat: ["to"],
  page: ["pages"],
  basedir: ["base_dir"],
  template: ["kind"],
  type: ["kind", "to"],
  numbersections: ["number_sections"],
  maxpages: ["max_pages"],
  papersize: ["paper"],
};

// ------------------------------------------------------------------ the server

export function createMcpServer(options: McpOptions = {}): McpServer {
  const root = workspace(options.root);
  const timeoutMs = options.timeoutMs ?? 120_000;
  const serverInfo = { name: "texwright", version: serverVersion() };

  /** Resolve a caller-supplied path against the root and refuse anything outside it. */
  const inRoot = (p: string, what: string): string => {
    const abs = resolve(root, p);
    const within = isInsideLexically(abs, [root]);
    if (within && isInside(abs, [root])) return abs;
    // "report.pdf/new.pdf" is refused because its folder is a file. Looked at only now: each look at the disk costs every call.
    for (let up = dirname(abs); within && up.length > root.length; up = dirname(up)) {
      if (existsSync(up) && isInside(up, [root]) && statSync(up).isFile()) throw new ArgumentError(`${what} "${p}" cannot be used: ${up} is a file, not a folder`);
    }
    throw new PathError(`${what} "${p}" is outside the workspace ${root}`);
  };

  const baseOptions = (args: InputArgs): Omit<ConvertOptions, "to"> => {
    if (args.source === undefined && !args.path) throw new ArgumentError("Give `source` (the document text) or `path` (a file in the workspace).");
    const meta: ConvertOptions["meta"] = {};
    if (args.bibliography) meta.bibliography = args.bibliography;
    if (args.citation_style) meta.citationStyle = args.citation_style;
    const input = args.path ? inRoot(args.path, "path") : undefined;
    const baseDir = args.base_dir ? inRoot(args.base_dir, "base_dir") : input ? dirname(input) : root;
    return {
      input,
      source: args.source,
      from: args.format,
      baseDir,
      files: args.files,
      meta,
      brand: args.brand,
      brandPaths: [root],
      slides: args.slides,
      strict: args.strict,
      allowNet: options.allowNet,
    };
  };

  /** A tool result; with `compact`, the diagnostics become one text line each. */
  const respond = (res: IsolatedResult, compact?: boolean): ToolResult => {
    const url = res.output && options.publish ? options.publish(res.output) : undefined;
    return json({ ...res, ...(url ? { url } : {}), ...(compact ? { diagnostics: formatCompact(res.diagnostics) } : {}) }, !res.ok);
  };
  const failure = (e: unknown): ToolResult => {
    if (e instanceof PathError) return pathFailure(e.message);
    if (e instanceof ArgumentError) return json({ ok: false, error: e.message }, true);
    const why = outputProblem(e);
    if (why) return json({ ok: false, diagnostics: [{ code: "IO004", severity: "error", message: why.message, ...(why.hint ? { hint: why.hint } : {}) }] }, true);
    if (process.env.TEXWRIGHT_DEBUG) process.stderr.write(`${(e as Error).stack ?? String(e)}\n`);
    return json({ ok: false, diagnostics: [{ code: "INT001", severity: "error", message: `texwright failed: ${(e as Error).message.split("\n")[0]}`, hint: "This is a bug in texwright. Please report it with the request" }] }, true);
  };

  const tools: Tool[] = [
    {
      name: "render_document",
      title: "Render a document",
      description:
        "Make a finished PDF, Word file (docx), PowerPoint deck (pptx) or web page from text, or convert a Markdown, LaTeX or Word file to any of them in one call: reports, papers, letters, memos, résumés, invoices, menus, certificates, flyers, newsletters, handouts, slides, charts (also straight from a CSV file). Takes Markdown, LaTeX, a Word file (.docx) or a texwright JSON document, and can also write Markdown (md) or JSON; the file goes into the workspace. LaTeX math, numbered equations/figures/tables, cross-references (@fig:x, \\ref{}), citations ([@key], \\cite{}) and a table of contents are supported. Returns the output path and diagnostics; when ok is false, fix the reported lines and call again. Call get_guide once for the syntax.",
      inputSchema: { type: "object", properties: RENDER_PROPERTIES },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      async run(raw, signal) {
        const args = raw as RenderArgs;
        let fresh: string | undefined;
        try {
          const to = outputFormat(args);
          const opts: ConvertOptions = { ...baseOptions(args), to };
          opts.meta = { ...opts.meta };
          if (args.toc !== undefined) opts.meta.toc = args.toc;
          if (args.number_sections !== undefined) opts.meta.numberSections = args.number_sections;
          if (args.title) opts.meta.titleText = args.title;
          opts.theme = args.theme;
          if (args.template) {
            if (to !== "docx") throw new ArgumentError("`template` is for Word output: give it with to: \"docx\"");
            opts.template = inRoot(args.template, "template");
          }
          opts.paper = args.paper;
          if (args.max_pages) opts.maxPages = args.max_pages;
          opts.output = args.output_path
            ? inRoot(args.output_path, "output_path")
            : opts.input
              ? defaultOutput(opts.input, to)
              : join(options.publish ? root : (fresh = mkdtempSync(join(tmpdir(), "texwright-mcp-"))), `document.${to}`);
          const res = await runIsolated({ op: "convert", options: opts }, timeoutMs, signal);
          if (fresh && !res.output) {
            try {
              rmdirSync(fresh);
            } catch {
              // Not empty after all: left as it is.
            }
          }
          return respond(res, args.compact);
        } catch (e) {
          return failure(e);
        }
      },
    },
    {
      name: "preview_page",
      title: "Look at pages",
      description:
        "Typeset the document exactly as the PDF would be and return pages as PNG images, so you can see the result: layout, figures, tables, math, what overflows. Also returns the page count and the page each heading, figure, table and numbered equation landed on, to decide which pages to look at. `pages` defaults to [1], at most 4 per call; `dpi` defaults to 100 (a letter page is then 850 x 1100 pixels).",
      inputSchema: {
        type: "object",
        properties: {
          ...INPUT_PROPERTIES,
          pages: { type: "array", items: { type: "integer", minimum: 1 }, description: "1-based page numbers, default [1]; at most 4" },
          dpi: { type: "integer", minimum: 40, maximum: 200, description: "Resolution, default 100" },
        },
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
      async run(raw, signal) {
        const args = raw as InputArgs & { pages?: number[]; dpi?: number };
        try {
          const pages = (args.pages?.length ? args.pages : [1]).slice(0, 4);
          const res = await runIsolated({ op: "preview", options: { ...baseOptions(args), pages, dpi: args.dpi ?? 100 } }, timeoutMs, signal);
          const drawn = res.pages ?? [];
          const summary = {
            ok: res.ok,
            pageCount: res.pageCount,
            pages: drawn.map((p) => ({ page: p.page, width: p.width, height: p.height })),
            // Where things are, so the next call can ask for the right page; long documents are cut short.
            placement: (res.placement ?? []).slice(0, 200),
            diagnostics: args.compact ? formatCompact(res.diagnostics) : res.diagnostics,
          };
          return {
            content: [
              { type: "text", text: JSON.stringify(summary, null, 2) },
              ...drawn.map((p) => ({ type: "image" as const, data: Buffer.from(p.png).toString("base64"), mimeType: "image/png" })),
            ],
            isError: !res.ok,
          };
        } catch (e) {
          return failure(e);
        }
      },
    },
    {
      name: "check_document",
      title: "Check a document",
      description:
        "Validate a document without rendering: parses it, numbers everything, typesets every formula, resolves references, citations and images. Returns diagnostics with stable codes, line, column and a hint; many carry a `fix` ({line, col, old, new, safe}) you can apply as an edit. Fast; use it after every edit.",
      inputSchema: { type: "object", properties: INPUT_PROPERTIES },
      annotations: { readOnlyHint: true, openWorldHint: false },
      async run(raw, signal) {
        try {
          return respond(await runIsolated({ op: "check", options: { ...baseOptions(raw as InputArgs), to: "html" } }, timeoutMs, signal), (raw as InputArgs).compact);
        } catch (e) {
          return failure(e);
        }
      },
    },
    {
      name: "fix_document",
      title: "Apply safe fixes",
      description:
        "Check the file at `path`, apply every safe fix (typos in labels, keys, commands and image names; missing closers; broken front matter) to it and the files it includes, and check again. Returns the fixes written and the remaining diagnostics. Writes files in the workspace.",
      inputSchema: { type: "object", properties: { path: INPUT_PROPERTIES.path!, bibliography: INPUT_PROPERTIES.bibliography!, compact: INPUT_PROPERTIES.compact! }, required: ["path"] },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      async run(raw, signal) {
        try {
          const args = raw as InputArgs;
          if (!args.path) throw new ArgumentError("Give `path`: fixes are written back to the file.");
          return respond(await runIsolated({ op: "fix", options: { ...baseOptions({ path: args.path, bibliography: args.bibliography }), to: "html" } }, timeoutMs, signal), args.compact);
        } catch (e) {
          return failure(e);
        }
      },
    },
    // ---------------------------------------------------------------- repair_document (src/repair.ts)
    {
      name: "repair_document",
      title: "Repair and render",
      description:
        "One call for the whole fix loop: check the file at `path`, apply every safe fix (typos in labels, keys, commands, environment and image names and option values; missing } \\right \\end{...}; broken front matter) until nothing more applies, taking back any round that makes it worse, then render it when no errors are left. Returns what was fixed (line, old -> new), what is left (each with a hint and, where known, a fix marked safe or not: apply the unsafe ones after a look), the output path, page count and where headings, figures and tables landed. With `compact` (default true) the report is a few short text lines. Writes the file and the output in the workspace.",
      inputSchema: {
        type: "object",
        properties: {
          path: INPUT_PROPERTIES.path!,
          bibliography: INPUT_PROPERTIES.bibliography!,
          to: TO,
          output_path: { type: "string", description: "Where to write the result, inside the workspace; default next to `path`" },
          compact: { type: "boolean", description: "Short text lines instead of JSON (default true)" },
          budget: { type: "integer", minimum: 200, description: "Most characters of the compact report (default 4000); the rest is counted, not listed" },
        },
        required: ["path"],
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      async run(raw, signal) {
        try {
          const args = raw as InputArgs & { to?: OutputFormat; output_path?: string; budget?: number };
          if (!args.path) throw new ArgumentError("Give `path`: fixes are written back to the file.");
          const to = outputFormat(args);
          const opts = baseOptions({ path: args.path, bibliography: args.bibliography });
          const output = args.output_path ? inRoot(args.output_path, "output_path") : defaultOutput(opts.input, to);
          const { repairDocument, formatRepair } = await import("./repair.js");
          const report = await repairDocument((req) => runIsolated(req, timeoutMs, signal), opts, to, output);
          const url = report.output && options.publish ? options.publish(report.output) : undefined;
          if (args.compact === false) return json({ ...report, ...(url ? { url } : {}) }, !report.ok);
          return { content: [{ type: "text", text: `${formatRepair(report, args.path, args.budget ?? 4000)}${url ? `\ndownload ${url}` : ""}` }], isError: !report.ok };
        } catch (e) {
          return failure(e);
        }
      },
    },
    // ---------------------------------------------------------------- end of repair_document
    // ---------------------------------------------------------------- quality_report (src/quality)
    {
      name: "quality_report",
      title: "Quality report",
      description:
        "Lay the document out, draw its pages and check everything at once: structure, references, math, layout (overflow, overlaps, blank pages), typography, tables, images and accessibility. Returns a pass or fail at the chosen strictness, a 0 to 100 score with the points each problem cost, and per finding its code, page, box in points, source line, and whether the layout already repaired it, an edit fixes it (`fix`), or it needs a look. Use it before handing a document over. With `compact` (default true) the report is short text lines; `compact: false` gives the JSON described by `texwright schema report`. Writes nothing.",
      inputSchema: {
        type: "object",
        properties: {
          ...Object.fromEntries(Object.entries(INPUT_PROPERTIES).filter(([k]) => k !== "strict" && k !== "compact")),
          strictness: { type: "string", enum: ["draft", "standard", "strict"], description: "draft: no errors. standard (default): no errors, at least 80 points and nothing cut off by the edge of the page. strict: no errors and no warnings" },
          compact: { type: "boolean", description: "Short text lines instead of JSON (default true)" },
        },
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
      async run(raw, signal) {
        try {
          const args = raw as InputArgs & { strictness?: "draft" | "standard" | "strict" };
          const res = await runIsolated({ op: "quality", options: { ...baseOptions(args), to: "pdf", strictness: args.strictness } }, timeoutMs, signal);
          if (!res.quality) return respond(res, args.compact);
          if (args.compact === false) return json(res.quality);
          return { content: [{ type: "text", text: formatReport(res.quality, args.path ?? "document") }] };
        } catch (e) {
          return failure(e);
        }
      },
    },
    // ---------------------------------------------------------------- end of quality_report
    {
      name: "outline_document",
      title: "Outline a document",
      description:
        "What is where in a document, without reading all of it: headings, figures, tables, equations, theorems and listings in order, with numbers, labels, source lines and how often each is referenced, plus cited keys and a word count. Use it to navigate long documents and to find unreferenced figures or tables.",
      inputSchema: { type: "object", properties: { ...INPUT_PROPERTIES, text: { type: "boolean", description: "Return the outline as short text lines instead of JSON" } } },
      annotations: { readOnlyHint: true, openWorldHint: false },
      async run(raw, signal) {
        try {
          const args = raw as InputArgs & { text?: boolean };
          const res = await runIsolated({ op: "outline", options: { ...baseOptions(args), to: "html" } }, timeoutMs, signal);
          if (args.text && res.outline) return { content: [{ type: "text", text: formatOutline(res.outline) }], isError: !res.ok };
          return respond(res, args.compact);
        } catch (e) {
          return failure(e);
        }
      },
    },
    {
      name: "get_schema",
      title: "Document JSON Schema",
      description: "JSON Schema of the texwright document tree. Use it to emit documents as JSON instead of Markdown or LaTeX.",
      inputSchema: { type: "object", properties: {} },
      annotations: { readOnlyHint: true, openWorldHint: false },
      async run() {
        return json(documentJsonSchema());
      },
    },
    {
      name: "get_guide",
      title: "Writing guide",
      description:
        "How to write documents for texwright: Markdown and LaTeX syntax, math, references, citations, figures, tables, layout keys, diagnostics and the fix-and-retry workflow. Pass short: true for a one-page cheat sheet, or code: 'REF001' for what one diagnostic code means, its usual cause and an example of the repair.",
      inputSchema: {
        type: "object",
        properties: {
          short: { type: "boolean", description: "The one-page cheat sheet instead of the full guide" },
          code: { type: "string", description: "Explain this diagnostic code instead" },
        },
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
      async run(raw) {
        const { short, code } = raw as { short?: boolean; code?: string };
        if (code !== undefined) {
          const { explain, formatExplanation } = await import("./explain.js");
          const e = explain(code);
          if (e.found) return { content: [{ type: "text", text: formatExplanation(e.found) }] };
          return json({ ok: false, error: `There is no diagnostic code "${code}"${e.near ? `; did you mean ${e.near}?` : ""}` }, true);
        }
        const text = readFileSync(join(packageRoot(), short ? "CHEATSHEET.md" : "AGENTS.md"), "utf8");
        return { content: [{ type: "text", text: short ? text : `${text}\n\nThemes: ${listThemes().join(", ")}` }] };
      },
    },
    {
      name: "import_brand",
      title: "Make a brand from an Office template",
      description:
        "Turn a company's PowerPoint or Word template (.pptx, .potx, .docx, .dotx) into a brand file: colors, typefaces, sizes, footer and logo. Writes the brand (and the logo beside it) in the workspace and returns it with notes on what to check. Then use it with `brand` in a document's front matter or as a render argument.",
      inputSchema: {
        type: "object",
        properties: {
          template: { type: "string", description: "The template, inside the workspace" },
          path: { type: "string", description: "Where to write the brand, e.g. brands/acme.yaml; existing files are not overwritten" },
        },
        required: ["template", "path"],
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      async run(raw) {
        const args = raw as { template: string; path: string };
        try {
          const source = inRoot(args.template, "template");
          const target = inRoot(args.path, "path");
          if (!/\.ya?ml$/i.test(target)) throw new PathError("`path` must end in .yaml");
          const { brandFromTemplate } = await import("./ooxml/template.js");
          const made = brandFromTemplate(readFileSync(source), args.template);
          const files: [string, string | Uint8Array][] = [[target, made.yaml], ...made.files.map((f): [string, Uint8Array] => [inRoot(join(dirname(args.path), f.name), "path"), f.bytes])];
          const clash = files.find(([f]) => existsSync(f));
          if (clash) return json({ ok: false, error: `${clash[0]} already exists; choose another path` }, true);
          for (const [f, bytes] of files) writeOutput(f, bytes);
          return json({ ok: true, written: files.map(([f]) => f), brand: made.yaml, notes: made.notes });
        } catch (e) {
          if (e instanceof PathError) return failure(e);
          return json({ ok: false, error: `Can't read ${args.template}: ${(e as Error).message}` }, true);
        }
      },
    },
    {
      name: "new_document",
      title: "Start from a template",
      description: `A complete, valid starter document to fill in. Kinds: ${TEMPLATES.map((t) => `${t.kind} (${t.description})`).join("; ")}. With \`path\`, writes it (and any files it uses, such as refs.bib) into the workspace; existing files are not overwritten.`,
      inputSchema: {
        type: "object",
        properties: {
          kind: { type: "string", enum: TEMPLATES.map((t) => t.kind) },
          path: { type: "string", description: "Where to write the document inside the workspace, e.g. report.md" },
        },
        required: ["kind"],
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      async run(raw) {
        const args = raw as { kind: string; path?: string };
        const tpl = template(args.kind);
        if (!tpl) return json({ ok: false, error: `Unknown kind "${args.kind}"` }, true);
        if (!args.path) return { content: [{ type: "text", text: tpl.text }] };
        try {
          const target = inRoot(args.path, "path");
          const files: [string, string][] = [[target, tpl.text], ...Object.entries(tpl.assets).map(([name, text]): [string, string] => [inRoot(join(dirname(args.path!), name), "path"), text])];
          const clash = files.find(([f]) => existsSync(f));
          if (clash) return json({ ok: false, error: `${clash[0]} already exists; choose another path` }, true);
          writeAll(files);
          return json({ ok: true, written: files.map(([f]) => f), next: "Edit the document, then call check_document with its path." });
        } catch (e) {
          return failure(e);
        }
      },
    },
  ];
  const byName = new Map(tools.map((t) => [t.name, t]));

  let protocolVersion: string | undefined;
  /** Requests being worked on, and those the client has since cancelled (their replies are not sent). */
  const inFlight = new Set<string>();
  const cancelled = new Set<string>();
  const aborts = new Map<string, AbortController>();
  const idKey = (id: RequestId) => `${typeof id}:${id}`;

  const request = async (method: string, params: Record<string, unknown>, inBatch: boolean, signal: AbortSignal): Promise<unknown> => {
    switch (method) {
      case "initialize": {
        if (inBatch) throw new RpcError(RPC_ERRORS.INVALID_REQUEST, "initialize can't be part of a batch");
        const requested = params.protocolVersion;
        if (typeof requested !== "string") throw new RpcError(RPC_ERRORS.INVALID_PARAMS, 'initialize needs "protocolVersion" (a string)');
        protocolVersion = PROTOCOL_VERSIONS.includes(requested) ? requested : LATEST_PROTOCOL_VERSION;
        return { protocolVersion, capabilities: { tools: {} }, serverInfo, instructions: INSTRUCTIONS };
      }
      case "ping":
        return {};
      case "tools/list":
        return {
          tools: tools.map((t) => ({ name: t.name, title: t.title, description: t.description, inputSchema: t.inputSchema, annotations: t.annotations })),
        };
      case "tools/call": {
        const name = params.name;
        if (typeof name !== "string") throw new RpcError(RPC_ERRORS.INVALID_PARAMS, 'tools/call needs "name" (a string)');
        const tool = byName.get(name);
        if (!tool) throw new RpcError(RPC_ERRORS.INVALID_PARAMS, `Unknown tool: ${name}`);
        const args = params.arguments ?? {};
        if (!isObject(args)) throw new RpcError(RPC_ERRORS.INVALID_PARAMS, '"arguments" must be an object');
        // Argument mistakes go back as a tool error, so the agent sees them and can fix the call.
        const issues = validate(args, tool.inputSchema, { maxIssues: 10 }).map((i) => `${i.path || "arguments"}: ${i.message}`);
        const known = tool.inputSchema.properties ?? {};
        for (const key of Object.keys(args)) {
          // A misnamed argument would otherwise be dropped in silence (the file written elsewhere, the text ignored).
          const meant = Object.hasOwn(known, key) ? undefined : ARGUMENT_ALIASES[key.toLowerCase().replace(/[-_]/g, "")]?.find((k) => Object.hasOwn(known, k) && !Object.hasOwn(args, k));
          if (meant) issues.push(`unknown argument "${key}"; did you mean "${meant}"?`);
        }
        if (issues.length) return json({ ok: false, error: `Invalid arguments for ${name}: ${issues.join("; ")}` }, true);
        return tool.run(args, signal);
      }
      default:
        throw new RpcError(RPC_ERRORS.METHOD_NOT_FOUND, `Method not found: ${method}`);
    }
  };

  const notification = (method: string, params: Record<string, unknown> | undefined): void => {
    if (method === "notifications/cancelled") {
      // Its worker is stopped and no reply is sent. A file it had already written stays.
      const id = params?.requestId;
      if ((typeof id === "string" || typeof id === "number") && inFlight.has(idKey(id))) {
        cancelled.add(idKey(id));
        aborts.get(idKey(id))?.abort();
      }
    }
    // notifications/initialized, notifications/roots/list_changed, progress...: nothing to do.
  };

  const error = (id: RequestId | null, code: number, message: string): JsonRpcResponse => ({ jsonrpc: "2.0", id, error: { code, message } });

  const single = async (msg: unknown, inBatch: boolean): Promise<JsonRpcResponse | undefined> => {
    if (!isObject(msg)) return error(null, RPC_ERRORS.INVALID_REQUEST, "Invalid Request: expected a JSON-RPC 2.0 object");
    const hasId = Object.hasOwn(msg, "id");
    const rawId = msg.id;
    const idOk = typeof rawId === "string" || (typeof rawId === "number" && Number.isFinite(rawId));
    const id = idOk ? (rawId as RequestId) : null;
    if (msg.jsonrpc !== "2.0") return error(id, RPC_ERRORS.INVALID_REQUEST, 'Invalid Request: "jsonrpc" must be "2.0"');
    if (typeof msg.method !== "string") {
      // A response to a request of ours; this server never sends any, so there is nothing to match.
      if (hasId && (Object.hasOwn(msg, "result") || Object.hasOwn(msg, "error"))) return undefined;
      return error(id, RPC_ERRORS.INVALID_REQUEST, 'Invalid Request: "method" must be a string');
    }
    if (hasId && !idOk) return error(null, RPC_ERRORS.INVALID_REQUEST, 'Invalid Request: "id" must be a string or a number');
    const params = msg.params;
    if (params !== undefined && !isObject(params)) {
      return hasId ? error(id, RPC_ERRORS.INVALID_PARAMS, '"params" must be an object') : undefined;
    }
    if (!hasId) {
      notification(msg.method, params);
      return undefined;
    }
    const key = idKey(id!);
    inFlight.add(key);
    const abort = new AbortController();
    aborts.set(key, abort);
    let reply: JsonRpcResponse;
    try {
      reply = { jsonrpc: "2.0", id, result: await request(msg.method, params ?? {}, inBatch, abort.signal) };
    } catch (e) {
      reply = e instanceof RpcError ? error(id, e.code, e.message) : error(id, RPC_ERRORS.INTERNAL_ERROR, `Internal error: ${(e as Error).message}`);
    }
    inFlight.delete(key);
    aborts.delete(key);
    return cancelled.delete(key) ? undefined : reply;
  };

  const handleMessage = async (message: unknown): Promise<unknown> => {
    if (!Array.isArray(message)) return single(message, false);
    if (message.length === 0) return error(null, RPC_ERRORS.INVALID_REQUEST, "Invalid Request: empty batch");
    if (protocolVersion !== BATCH_PROTOCOL_VERSION) {
      return error(null, RPC_ERRORS.INVALID_REQUEST, `Invalid Request: JSON-RPC batches are not supported${protocolVersion ? ` in protocol version ${protocolVersion}` : ""}; send one message per line`);
    }
    const replies = (await Promise.all(message.map((m) => single(m, true)))).filter((r) => r !== undefined);
    return replies.length ? replies : undefined;
  };

  return {
    get protocolVersion() {
      return protocolVersion;
    },
    handleMessage,
    async handleLine(line: string): Promise<string | undefined> {
      const text = line.trim();
      if (!text) return undefined;
      let message: unknown;
      try {
        message = JSON.parse(text);
      } catch (e) {
        return JSON.stringify(error(null, RPC_ERRORS.PARSE_ERROR, `Parse error: ${(e as Error).message}`));
      }
      const reply = await handleMessage(message);
      return reply === undefined ? undefined : JSON.stringify(reply);
    },
  };
}

/**
 * The workspace folder. `~/...` is the user's own folder: agent packages name one that way when the
 * app that starts them can't say which folder it is working in, so it is made on first use.
 */
function workspace(root: string | undefined): string {
  if (!root?.startsWith("~/")) return resolve(root ?? process.cwd());
  const dir = join(homedir(), root.slice(2));
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** Run the server on stdin/stdout until the client disconnects. */
export async function runMcpServer(options: McpOptions = {}): Promise<void> {
  const server = createMcpServer(options);
  // Load the worker while the client is still starting up, so the first request is as quick as the rest.
  warmUpIsolated();
  const shutdown = () => process.exit(0);
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  process.stdout.on("error", shutdown); // the client went away
  const send = (line: string | undefined) => {
    if (line !== undefined) process.stdout.write(`${line}\n`);
  };
  let open = 0;
  let ended = false;
  const dispatch = (line: string) => {
    open++;
    server
      .handleLine(line)
      .then(send, (e: Error) => send(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: RPC_ERRORS.INTERNAL_ERROR, message: e.message } })))
      .finally(() => {
        open--;
        if (ended && !open) finish();
      });
  };
  /** Leaves once what was written has gone out. */
  const finish = () => process.stdout.write("", shutdown);

  // Newline-delimited messages; only new data is searched for line ends, so a long message costs linear time.
  let parts: string[] = [];
  let size = 0;
  let skipping = false;
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk: string) => {
    let start = 0;
    for (let nl = chunk.indexOf("\n"); nl >= 0; nl = chunk.indexOf("\n", start)) {
      const piece = chunk.slice(start, nl);
      start = nl + 1;
      if (skipping) {
        skipping = false;
        continue;
      }
      parts.push(piece);
      const line = parts.join("");
      parts = [];
      size = 0;
      dispatch(line);
    }
    if (start < chunk.length && !skipping) {
      parts.push(chunk.slice(start));
      size += chunk.length - start;
      if (size > MAX_MESSAGE) {
        parts = [];
        size = 0;
        skipping = true;
        send(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: RPC_ERRORS.INVALID_REQUEST, message: `Invalid Request: message longer than ${MAX_MESSAGE} characters` } }));
      }
    }
  });
  process.stdin.on("end", () => {
    // A last line without a line end counts too.
    if (parts.length && !skipping) dispatch(parts.join(""));
    // The client may have sent its requests and closed its end (a pipe): they are still answered. A
    // client that is gone shows when an answer cannot be written, and the time limit bounds the rest.
    ended = true;
    if (!open) finish();
  });
  // Keep running until the client disconnects.
  await new Promise<void>(() => undefined);
}
