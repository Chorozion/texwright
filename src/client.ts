/**
 * The JavaScript client for a texwright server (`texwright serve`): `import { Texwright } from "texwright/client"`.
 *
 * It is one file on fetch alone, so it runs in Node, Deno, Bun, workers and browsers. It does no
 * typesetting itself: to convert in the same process, import `convert` from "texwright" instead.
 *
 * Problems in a document come back in `diagnostics` and are never thrown. What is thrown is a
 * TexwrightError: the server can't be reached, refused the request, or failed.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import type { Diagnostic, Fix } from "./diagnostics.js";
import type { OutputFormat, Placement } from "./index.js";
import type { Outline } from "./outline.js";
import type { QualityReport, Strictness } from "./quality/report.js";

export interface ClientOptions {
  /** Default http://127.0.0.1:8787. */
  url?: string;
  /** The server's token, when it has one. */
  token?: string;
  /** Milliseconds to wait for an answer. Default 120 s. */
  timeoutMs?: number;
  /** How often a busy server (503) is asked again. Default 3. */
  retries?: number;
  fetch?: typeof fetch;
}

export interface DocumentOptions {
  /** "docx" with the file in base64 as the source. */
  format?: "markdown" | "latex" | "json" | "docx";
  /** Files the document uses, by relative name: text, or bytes. */
  files?: Record<string, string | Uint8Array>;
  brand?: string;
  slides?: boolean;
  theme?: "article" | "modern" | "compact" | "elegant";
  paper?: "letter" | "a4" | "a5" | "legal" | "b5";
  margin?: string;
  maxPages?: number;
  toc?: boolean;
  numberSections?: boolean;
  title?: string;
  bibliography?: string[];
  citationStyle?: "numeric" | "author-year";
  /** Treat warnings as errors. */
  strict?: boolean;
}

export interface CheckResult {
  /** False when the document has errors. */
  ok: boolean;
  diagnostics: Diagnostic[];
}
export interface RenderResult extends CheckResult {
  /** The document; absent when nothing could be made. */
  bytes?: Uint8Array;
  name?: string;
  mime?: string;
  stats?: { pages?: number; passes?: number; ms: number };
  placement?: Placement[];
}
export interface RepairResult extends RenderResult {
  /** The document with the fixes in it. */
  source: string;
  fixed: Fix[];
  unplaced: Fix[];
  errors: number;
  warnings: number;
}
export interface PreviewResult extends CheckResult {
  pageCount?: number;
  placement?: Placement[];
  pages: { page: number; width: number; height: number; png: Uint8Array }[];
}

export class TexwrightError extends Error {
  constructor(
    message: string,
    /** The server's name for it ("busy", "bad_request"), or "unreachable" and "timeout". */
    readonly code: string,
    /** HTTP status; 0 when there was no answer. */
    readonly status = 0,
  ) {
    super(message);
    this.name = "TexwrightError";
  }
}

const NAMES: Partial<Record<keyof DocumentOptions, string>> = { maxPages: "max_pages", numberSections: "number_sections", citationStyle: "citation_style" };

function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function fromBase64(text: string): Uint8Array {
  const s = atob(text);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

/** The request's JSON: options under the names the API uses, bytes as base64. */
function toBody(source: string, options: DocumentOptions, more: Record<string, unknown> = {}): Record<string, unknown> {
  const body: Record<string, unknown> = { source };
  for (const [k, v] of Object.entries(options)) {
    if (v === undefined) continue;
    if (k === "files") body.files = Object.fromEntries(Object.entries(v as Record<string, string | Uint8Array>).map(([n, x]) => [n, typeof x === "string" ? x : { base64: toBase64(x) }]));
    else body[NAMES[k as keyof DocumentOptions] ?? k] = v;
  }
  for (const [k, v] of Object.entries(more)) if (v !== undefined) body[k] = v;
  return body;
}

interface WireFile {
  name: string;
  mime: string;
  base64: string;
}

/** The reply with its base64 file as bytes. */
function withBytes<T>(reply: Record<string, unknown>): T {
  const { file, ...rest } = reply as { file?: WireFile };
  return { ...rest, ...(file ? { name: file.name, mime: file.mime, bytes: fromBase64(file.base64) } : {}) } as T;
}

export class Texwright {
  private readonly url: string;
  private readonly options: ClientOptions;

  constructor(options: ClientOptions = {}) {
    this.url = (options.url ?? "http://127.0.0.1:8787").replace(/\/+$/, "");
    this.options = options;
  }

  /** Converts a document. Check `ok`, then use `bytes`. */
  async render(source: string, options: DocumentOptions & { to?: OutputFormat } = {}): Promise<RenderResult> {
    return withBytes(await this.post("render", toBody(source, options)));
  }

  /** Validates without rendering. */
  async check(source: string, options: DocumentOptions = {}): Promise<CheckResult> {
    return (await this.post("check", toBody(source, options))) as unknown as CheckResult;
  }

  /** Applies every safe fix, renders when no errors are left, and returns the corrected source. */
  async repair(source: string, options: DocumentOptions & { to?: OutputFormat } = {}): Promise<RepairResult> {
    return withBytes(await this.post("repair", toBody(source, options)));
  }

  /** Pages or slides as PNG images; the first one unless `pages` says which (at most 20). */
  async preview(source: string, options: DocumentOptions & { pages?: number[]; dpi?: number } = {}): Promise<PreviewResult> {
    const r = (await this.post("preview", toBody(source, options))) as unknown as CheckResult & { page_count?: number; placement?: Placement[]; pages: { page: number; width: number; height: number; png_base64: string }[] };
    return {
      ok: r.ok,
      diagnostics: r.diagnostics,
      pageCount: r.page_count,
      placement: r.placement,
      pages: r.pages.map(({ png_base64, ...p }) => ({ ...p, png: fromBase64(png_base64) })),
    };
  }

  /** Headings, figures, tables, equations and citations, in order. */
  async outline(source: string, options: DocumentOptions = {}): Promise<CheckResult & { outline?: Outline }> {
    return (await this.post("outline", toBody(source, options))) as unknown as CheckResult & { outline?: Outline };
  }

  /** Draws the pages and judges them: `ok` when they pass, and `report` with the score and each finding. */
  async report(source: string, options: DocumentOptions & { strictness?: Strictness } = {}): Promise<CheckResult & { report?: QualityReport }> {
    return (await this.post("report", toBody(source, options))) as unknown as CheckResult & { report?: QualityReport };
  }

  /** A starter document: its source, and the files it uses. */
  async template(kind: string): Promise<{ kind: string; source: string; files?: Record<string, string> }> {
    return (await this.request("GET", `templates/${encodeURIComponent(kind)}`)) as { kind: string; source: string; files?: Record<string, string> };
  }

  async health(): Promise<{ ok: boolean; name: string; version: string }> {
    return (await this.request("GET", "health")) as { ok: boolean; name: string; version: string };
  }

  private post(op: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.request("POST", op, body);
  }

  private async request(method: string, path: string, body?: Record<string, unknown>): Promise<Record<string, unknown>> {
    const { token, timeoutMs = 120_000, retries = 3 } = this.options;
    const send = this.options.fetch ?? fetch;
    const headers: Record<string, string> = {};
    if (body) headers["Content-Type"] = "application/json";
    if (token) headers.Authorization = `Bearer ${token}`;
    const text = body && JSON.stringify(body);
    for (let attempt = 0; ; attempt++) {
      let res: Response;
      let value: Record<string, unknown>;
      try {
        res = await send(`${this.url}/v1/${path}`, { method, headers, body: text, signal: AbortSignal.timeout(timeoutMs) });
        value = (await res.json()) as Record<string, unknown>;
      } catch (e) {
        const name = (e as Error).name;
        if (name === "TimeoutError") throw new TexwrightError(`No answer from ${this.url} in ${Math.round(timeoutMs / 1000)} s`, "timeout");
        if (name === "SyntaxError") throw new TexwrightError(`${this.url} answered with something that is not JSON; is it a texwright server?`, "not_texwright");
        throw new TexwrightError(`Can't reach a texwright server at ${this.url}; start one with: texwright serve`, "unreachable");
      }
      if (res.ok) return value;
      if (res.status === 503 && attempt < retries) {
        const wait = Number(res.headers.get("retry-after")) || 1;
        await new Promise((go) => setTimeout(go, Math.min(wait, 10) * 1000));
        continue;
      }
      const problem = value.error as { code?: string; message?: string } | undefined;
      throw new TexwrightError(problem?.message ?? `HTTP ${res.status}`, problem?.code ?? "http", res.status);
    }
  }
}
