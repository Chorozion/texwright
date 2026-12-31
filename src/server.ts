/**
 * texwright over HTTP: a REST API under /v1 and the MCP tools at /mcp, from one small server
 * (`texwright serve`) on Node's own http module.
 *
 *   POST /v1/render   {source, to, files, brand, ...}  the document, as JSON with base64 or as raw bytes
 *   POST /v1/check | preview | outline | report | repair   what the command line's commands do
 *   GET  /v1/health | openapi.json | guide | schema | templates | codes
 *   POST /mcp                                          MCP over Streamable HTTP
 *
 * What a caller can reach: nothing on this machine but its own request. Documents and the files
 * they use travel in the request; each request (each MCP session) works in a temporary folder of
 * its own that is removed afterwards. Nothing is fetched from the network, and conversions run in
 * worker threads with a time limit.
 *
 * Who can call: this computer only, unless the person who starts it says otherwise. Listening on
 * another address is refused without a token, and a browser page from elsewhere is refused by its
 * Origin and Host headers (a page can reach 127.0.0.1 through a rebound name). It speaks plain
 * HTTP: on a public address, put it behind a proxy that does TLS.
 *
 * It keeps no accounts, no logs of document text and no history.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { type IncomingMessage, type Server, type ServerResponse, createServer } from "node:http";
import { type AddressInfo, isIP } from "node:net";
import { availableParallelism, cpus, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { CODES, type Diagnostic, formatCompact } from "./diagnostics.js";
import type { ConvertOptions, OutputFormat } from "./index.js";
import { documentJsonSchema } from "./index.js";
import { type IsolatedResult, runIsolated, warmUpIsolated } from "./isolate.js";
import { type McpServer, createMcpServer } from "./mcp.js";
import { repairDocument } from "./repair.js";
import { TEMPLATES, template } from "./templates.js";
import { type JsonSchema, validate } from "./util/validate.js";
import { packageRoot } from "./write/assets.js";

export interface ServeOptions {
  /** Default 127.0.0.1. Any other address needs `token`. */
  host?: string;
  /** Default 8787; 0 picks a free one. */
  port?: number;
  /** Callers must send `Authorization: Bearer <token>`. */
  token?: string;
  /** Web origins whose pages may call it (CORS), such as "https://app.example.com". */
  origins?: string[];
  /** Host names it answers to besides the address it listens on (behind a proxy). */
  hosts?: string[];
  /** The address callers see, for links to rendered files: "https://docs.example.com". */
  publicUrl?: string;
  /** Per-request limit on the conversion. Default 60 s. */
  timeoutMs?: number;
  /** Largest request body. Default 24 MB. */
  maxBody?: number;
  /** Conversions at once; more wait, and past four times as many are told to try later. */
  concurrency?: number;
}

export const MIME: Record<OutputFormat, string> = {
  pdf: "application/pdf",
  html: "text/html; charset=utf-8",
  json: "application/json",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  md: "text/markdown; charset=utf-8",
};

const MAX_FILES = 200;
const MAX_SESSIONS = 64;
const SESSION_IDLE_MS = 30 * 60_000;
const LINK_MS = 60 * 60_000;
const MAX_LINKS = 500;
const MAX_LINK_BYTES = 256 * 1024 * 1024;

class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly headers: Record<string, string> = {},
  ) {
    super(message);
  }
}

// ------------------------------------------------------------------ requests

const FILES: JsonSchema = {
  type: "object",
  description: "Files the document uses (images, .bib files, \\input files, fonts, a brand), by relative name: text as a string, anything else as {\"base64\": \"...\"}",
  additionalProperties: { anyOf: [{ type: "string" }, { type: "object", properties: { base64: { type: "string" } }, required: ["base64"], additionalProperties: false }] },
};

const INPUT: Record<string, JsonSchema> = {
  source: { type: "string", description: "The document; a Word file in base64, with format docx" },
  format: { type: "string", enum: ["markdown", "latex", "json", "docx"], description: "Default markdown" },
  files: FILES,
  brand: { type: "string", description: "A brand file among `files` (acme for acme.yaml), or a bundled brand" },
  slides: { type: "boolean", description: "Lay the document out as slides (pptx always does)" },
  theme: { type: "string", enum: ["article", "modern", "compact", "elegant"] },
  paper: { type: "string", enum: ["letter", "a4", "a5", "legal", "b5"] },
  margin: { type: "string" },
  max_pages: { type: "integer", minimum: 1 },
  toc: { type: "boolean" },
  number_sections: { type: "boolean" },
  title: { type: "string" },
  bibliography: { type: "array", items: { type: "string" }, description: "Bibliography files among `files`" },
  citation_style: { type: "string", enum: ["numeric", "author-year"] },
  strict: { type: "boolean", description: "Treat warnings as errors" },
  compact: { type: "boolean", description: "Diagnostics as one line of text each" },
};
const TO: JsonSchema = { type: "string", enum: Object.keys(MIME), default: "pdf" };
const body = (properties: Record<string, JsonSchema>): JsonSchema => ({ type: "object", properties, required: ["source"], additionalProperties: false });

const ROUTES: Record<string, { summary: string; schema: JsonSchema }> = {
  render: { summary: "Convert a document. JSON with the file as base64, or the file itself when the Accept header names its type.", schema: body({ ...INPUT, to: TO }) },
  check: { summary: "Validate a document without rendering it", schema: body(INPUT) },
  preview: {
    summary: "Pages or slides as PNG images",
    schema: body({ ...INPUT, pages: { type: "array", items: { type: "integer", minimum: 1 }, description: "Default [1], at most 20" }, dpi: { type: "integer", minimum: 40, maximum: 200 } }),
  },
  outline: { summary: "What is where in a document", schema: body(INPUT) },
  report: {
    summary: "Draw the pages and judge them: pass or fail, a score, and every finding with its page and box",
    schema: body({ ...INPUT, strictness: { type: "string", enum: ["draft", "standard", "strict"], description: "draft: no errors. standard (default): no errors, at least 80 points and nothing cut off by the page. strict: no errors and no warnings" } }),
  },
  repair: { summary: "Apply every safe fix, render when no errors are left, and return the corrected source", schema: body({ ...INPUT, to: TO }) },
};

interface Input {
  source: string;
  format?: "markdown" | "latex" | "json" | "docx";
  files?: Record<string, string | { base64: string }>;
  brand?: string;
  slides?: boolean;
  theme?: string;
  paper?: ConvertOptions["paper"];
  margin?: string;
  max_pages?: number;
  toc?: boolean;
  number_sections?: boolean;
  title?: string;
  bibliography?: string[];
  citation_style?: "numeric" | "author-year";
  strict?: boolean;
  compact?: boolean;
  to?: OutputFormat;
  pages?: number[];
  dpi?: number;
  strictness?: "draft" | "standard" | "strict";
}

/** A name for a file inside the request's folder, or undefined for one that could leave it or that Windows treats as a device. */
export function safeName(name: string): string | undefined {
  const parts = name.replace(/\\/g, "/").split("/");
  if (!name || name.length > 240 || parts.length > 8) return undefined;
  for (const p of parts) {
    if (!p || p === "." || p === ".." || /[<>:"|?*\u0000-\u001f]/.test(p) || /[. ]$/.test(p) || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(p)) return undefined;
  }
  return parts.join("/");
}

function writeFiles(dir: string, files: Input["files"], reserved: string): void {
  const entries = Object.entries(files ?? {});
  if (entries.length > MAX_FILES) throw new HttpError(413, "too_many_files", `At most ${MAX_FILES} files per request`);
  for (const [name, value] of entries) {
    const safe = safeName(name);
    if (!safe || safe.toLowerCase() === reserved) throw new HttpError(400, "bad_file_name", `File name ${JSON.stringify(name.slice(0, 100))} can't be used`);
    const target = join(dir, safe);
    try {
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, typeof value === "string" ? value : Buffer.from(value.base64, "base64"));
    } catch {
      throw new HttpError(400, "bad_file_name", `File ${JSON.stringify(name.slice(0, 100))} clashes with another file`);
    }
  }
}

/**
 * Paths in the request's folder, as the caller named them.
 * sx! MCP answers are JSON inside a JSON string, so a Windows path also shows up with its backslashes doubled.
 */
function relativePaths<T>(value: T, dir: string): T {
  const spellings = [...new Set([dir, realpathSync.native(dir)].flatMap((d) => [d, d.replace(/\\/g, "\\\\"), d.replace(/\\/g, "/")]))];
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") {
      let s = v;
      for (const d of spellings) {
        if (!s.includes(d)) continue;
        for (const sep of ["\\\\", "\\", "/"]) s = s.split(d + sep).join("");
        s = s.split(d).join("(your files)");
      }
      return s;
    }
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object" && !(v instanceof Uint8Array)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return walk(value) as T;
}

// ------------------------------------------------------------------ the server

/** Runs at most `limit` jobs at once; the rest wait in order, and past `queue` waiting they are refused. */
class Gate {
  private running = 0;
  private readonly waiting: (() => void)[] = [];
  constructor(
    private readonly limit: number,
    private readonly queue: number,
  ) {}

  async run<T>(job: () => Promise<T>): Promise<T> {
    if (this.running >= this.limit) {
      if (this.waiting.length >= this.queue) throw new HttpError(503, "busy", "The server is busy; try again shortly", { "Retry-After": "2" });
      await new Promise<void>((go) => this.waiting.push(go));
    } else this.running++;
    try {
      return await job();
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.running--;
    }
  }
}

interface Session {
  mcp: McpServer;
  dir: string;
  used: number;
}

const isLoopback = (host: string) => host === "localhost" || host === "::1" || (isIP(host) === 4 && host.startsWith("127."));
const digest = (s: string) => createHash("sha256").update(s).digest();

function version(): string {
  try {
    return String(JSON.parse(readFileSync(join(packageRoot(), "package.json"), "utf8")).version);
  } catch {
    return "0.0.0";
  }
}

/** The API, ready to listen. */
export function createHttpServer(options: ServeOptions = {}): Server {
  const host = options.host ?? "127.0.0.1";
  if (!isLoopback(host) && !options.token) throw new Error(`Listening on ${host} lets other computers in, so it needs a token (TEXWRIGHT_TOKEN or --token-file)`);
  if (options.token !== undefined && options.token.length < 16) throw new Error("The token must be at least 16 characters long");
  const token = options.token ? digest(options.token) : undefined;
  const timeoutMs = options.timeoutMs ?? 60_000;
  const maxBody = options.maxBody ?? 24 * 1024 * 1024;
  const limit = options.concurrency ?? Math.max(1, Math.min(4, Math.floor((availableParallelism?.() ?? cpus().length) / 2)));
  const gate = new Gate(limit, limit * 4);
  const origins = new Set((options.origins ?? []).map((o) => o.replace(/\/$/, "").toLowerCase()));
  const hosts = new Set((options.hosts ?? []).map((h) => h.toLowerCase()));
  if (options.publicUrl) hosts.add(new URL(options.publicUrl).hostname.toLowerCase());
  const home = mkdtempSync(join(tmpdir(), "texwright-serve-"));
  const sessions = new Map<string, Session>();
  /** Rendered files to download, by an unguessable name. */
  const links = new Map<string, { bytes: Uint8Array; name: string; mime: string; until: number }>();
  const about = { name: "texwright", version: version() };

  const drop = (id: string) => {
    const s = sessions.get(id);
    sessions.delete(id);
    if (s) rmSync(s.dir, { recursive: true, force: true });
  };
  const sweep = () => {
    const now = Date.now();
    for (const [id, s] of sessions) if (now - s.used > SESSION_IDLE_MS) drop(id);
    for (const [id, l] of links) if (now > l.until) links.delete(id);
  };
  const timer = setInterval(sweep, 60_000);
  timer.unref();

  const publish = (bytes: Uint8Array, name: string, base: string): string => {
    const to = (name.split(".").pop() ?? "") as OutputFormat;
    const id = randomBytes(24).toString("base64url");
    links.set(id, { bytes, name, mime: MIME[to] ?? "application/octet-stream", until: Date.now() + LINK_MS });
    let total = 0;
    for (const l of links.values()) total += l.bytes.length;
    for (const [old, l] of links) {
      if (links.size <= MAX_LINKS && total <= MAX_LINK_BYTES) break;
      if (old === id) break;
      links.delete(old);
      total -= l.bytes.length;
    }
    return `${base}/files/${id}/${encodeURIComponent(name)}`;
  };

  /** Refuses callers that shouldn't be here, before anything of theirs is read. */
  const admit = (req: IncomingMessage, path: string): Record<string, string> => {
    const name = (req.headers.host ?? "").replace(/:\d+$/, "").replace(/^\[|\]$/g, "").toLowerCase();
    if (!(isLoopback(name) && isLoopback(host)) && name !== host.toLowerCase() && !hosts.has(name) && !(token && isIP(name))) {
      throw new HttpError(403, "bad_host", "This server doesn't answer to that host name (--allow-host adds one)");
    }
    const cors: Record<string, string> = {};
    const origin = req.headers.origin?.toLowerCase();
    if (origin !== undefined) {
      if (!origins.has(origin)) throw new HttpError(403, "bad_origin", "Pages from this origin may not call the server (--allow-origin adds one)");
      cors["Access-Control-Allow-Origin"] = req.headers.origin!;
      cors.Vary = "Origin";
      cors["Access-Control-Expose-Headers"] = "Mcp-Session-Id, X-Texwright-Pages, X-Texwright-Errors, X-Texwright-Warnings";
    }
    // A preflight carries no credentials; a file link is its own secret.
    if (token && req.method !== "OPTIONS" && path !== "/v1/health" && !path.startsWith("/files/")) {
      const given = /^Bearer\s+(.+)$/i.exec(req.headers.authorization ?? "")?.[1]?.trim();
      if (!given || !timingSafeEqual(digest(given), token)) throw new HttpError(401, "unauthorized", "Send the server's token as Authorization: Bearer <token>", { "WWW-Authenticate": "Bearer" });
    }
    return cors;
  };

  const readBody = async (req: IncomingMessage): Promise<unknown> => {
    if (!/^application\/json\b/i.test(req.headers["content-type"] ?? "")) throw new HttpError(415, "not_json", "Send JSON with Content-Type: application/json");
    if (Number(req.headers["content-length"] ?? 0) > maxBody) throw new HttpError(413, "too_large", `The request is larger than ${Math.round(maxBody / 1048576)} MB`);
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const c of req) {
      size += (c as Buffer).length;
      if (size > maxBody) throw new HttpError(413, "too_large", `The request is larger than ${Math.round(maxBody / 1048576)} MB`);
      chunks.push(c as Buffer);
    }
    try {
      return JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch (e) {
      throw new HttpError(400, "bad_json", `The request is not valid JSON: ${(e as Error).message}`);
    }
  };

  const baseUrl = (req: IncomingMessage) => options.publicUrl?.replace(/\/$/, "") ?? `http://${req.headers.host ?? `${host}:${options.port ?? 8787}`}`;

  const rest = async (op: string, req: IncomingMessage, res: ServerResponse, headers: Record<string, string>): Promise<void> => {
    const raw = await readBody(req);
    const issues = validate(raw, ROUTES[op]!.schema, { maxIssues: 10 });
    if (issues.length) throw new HttpError(400, "bad_request", issues.map((i) => `${i.path || "body"}: ${i.message}`).join("; "));
    const input = raw as Input;
    const to = input.to ?? "pdf";
    await gate.run(async () => {
      const dir = mkdtempSync(join(home, "r-"));
      try {
        const ext = input.format === "latex" ? "tex" : input.format === "json" || input.format === "docx" ? input.format : "md";
        const name = `document.${ext}`;
        writeFiles(dir, input.files, name);
        const file = join(dir, name);
        writeFileSync(file, input.format === "docx" ? Buffer.from(input.source, "base64") : input.source);
        const meta: NonNullable<ConvertOptions["meta"]> = {};
        if (input.bibliography) meta.bibliography = input.bibliography;
        if (input.citation_style) meta.citationStyle = input.citation_style;
        if (input.toc !== undefined) meta.toc = input.toc;
        if (input.number_sections !== undefined) meta.numberSections = input.number_sections;
        if (input.title) meta.titleText = input.title;
        const opts: Omit<ConvertOptions, "to" | "output"> = {
          input: file, from: input.format, meta, strict: input.strict, theme: input.theme, paper: input.paper, margin: input.margin, maxPages: input.max_pages, brand: input.brand, slides: input.slides, allowNet: false,
        };
        const shown = (ds: Diagnostic[]) => (input.compact ? formatCompact(relativePaths(ds, dir)) : relativePaths(ds, dir));
        const send = (value: Record<string, unknown>) => reply(res, 200, value, headers);
        const file64 = (path: string) => ({ name: `document.${to}`, mime: MIME[to], base64: readFileSync(path).toString("base64") });

        if (op === "repair" && input.format === "docx") throw new HttpError(400, "bad_request", "Fixes are edits to a text; render the Word file to md first");
        if (op === "repair") {
          const output = join(dir, `output.${to}`);
          const r = await repairDocument((q) => runIsolated(q, timeoutMs), opts, to, output);
          const { output: written, remaining, ...rest } = r;
          return send({ ...relativePaths(rest, dir), source: readFileSync(file, "utf8"), diagnostics: shown(remaining), ...(written && existsSync(written) ? { file: file64(written) } : {}) });
        }
        if (op === "report") {
          const r = await runIsolated({ op: "quality", options: { ...opts, to: "pdf", strictness: input.strictness } }, timeoutMs);
          // The document has no name here, so the report gives none.
          const report = r.quality && { ...relativePaths(r.quality, dir), file: undefined };
          return send({ ok: r.quality?.pass ?? false, diagnostics: shown(r.quality ? [] : r.diagnostics), report });
        }
        const r: IsolatedResult = await runIsolated(
          op === "preview"
            ? { op, options: { ...opts, pages: (input.pages?.length ? input.pages : [1]).slice(0, 20), dpi: input.dpi ?? 100 } }
            : { op: op === "render" ? "convert" : (op as "check" | "outline"), options: { ...opts, to: op === "render" ? to : "html", ...(op === "render" ? { output: join(dir, `output.${to}`) } : {}) } },
          timeoutMs,
        );
        const common = { ok: r.ok, diagnostics: shown(r.diagnostics) };
        if (op === "check") return send(common);
        if (op === "outline") return send({ ...common, outline: r.outline });
        if (op === "preview") return send({ ...common, page_count: r.pageCount, placement: r.placement, pages: (r.pages ?? []).map((p) => ({ page: p.page, width: p.width, height: p.height, png_base64: Buffer.from(p.png).toString("base64") })) });
        const made = r.output && existsSync(r.output) ? r.output : undefined;
        const count = (s: string) => String(r.diagnostics.filter((d) => d.severity === s).length);
        const wantsFile = (req.headers.accept ?? "").toLowerCase().includes(MIME[to].split(";")[0]!) && to !== "json";
        if (made && wantsFile) {
          const bytes = readFileSync(made);
          res.writeHead(200, { ...headers, ...SAFE, "Content-Type": MIME[to], "Content-Length": bytes.length, "Content-Disposition": `attachment; filename="document.${to}"`, "X-Texwright-Pages": String(r.stats?.pages ?? ""), "X-Texwright-Errors": count("error"), "X-Texwright-Warnings": count("warning") });
          res.end(bytes);
          return;
        }
        send({ ...common, stats: r.stats, placement: r.placement, ...(made ? { file: file64(made) } : {}),
          // The pictures of a document turned into Markdown, by the names its text has for them.
          ...(r.media?.length ? { files: Object.fromEntries(r.media.map((m) => [m, { base64: readFileSync(join(dir, m)).toString("base64") }])) } : {}) });
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  };

  const mcp = async (req: IncomingMessage, res: ServerResponse, headers: Record<string, string>): Promise<void> => {
    const id = req.headers["mcp-session-id"];
    const known = typeof id === "string" ? sessions.get(id) : undefined;
    if (req.method === "DELETE") {
      if (known) drop(id as string);
      res.writeHead(known ? 204 : 404, headers).end();
      return;
    }
    // No messages of the server's own to stream, which the protocol lets it say this way.
    if (req.method !== "POST") throw new HttpError(405, "method_not_allowed", "POST a JSON-RPC message", { Allow: "POST, DELETE" });
    const message = await readBody(req);
    const starts = !Array.isArray(message) && (message as { method?: unknown } | null)?.method === "initialize";
    let session = known;
    let sessionId = id as string | undefined;
    if (starts) {
      sweep();
      // The least recently used session makes room for a new one.
      while (sessions.size >= MAX_SESSIONS) drop([...sessions].reduce((a, b) => (a[1].used <= b[1].used ? a : b))[0]);
      sessionId = randomBytes(24).toString("base64url");
      const dir = mkdtempSync(join(home, "s-"));
      const base = baseUrl(req);
      session = {
        dir,
        used: Date.now(),
        mcp: createMcpServer({ root: dir, timeoutMs, publish: (file) => publish(readFileSync(file), basename(file), base) }),
      };
      sessions.set(sessionId, session);
    }
    if (!session) throw new HttpError(id ? 404 : 400, "no_session", id ? "This session has ended; send initialize again" : "Send initialize first, then its Mcp-Session-Id header with every request");
    session.used = Date.now();
    const s = session;
    const answer = await gate.run(() => s.mcp.handleMessage(message));
    s.used = Date.now();
    if (starts) headers["Mcp-Session-Id"] = sessionId!;
    if (answer === undefined) {
      res.writeHead(202, headers).end();
      return;
    }
    reply(res, 200, relativePaths(answer, s.dir), headers);
  };

  const get = (path: string, res: ServerResponse, headers: Record<string, string>, base: string): boolean => {
    const text = (type: string, value: string) => {
      res.writeHead(200, { ...headers, ...SAFE, "Content-Type": type }).end(value);
      return true;
    };
    const ok = (value: unknown) => {
      reply(res, 200, value, headers);
      return true;
    };
    if (path === "/v1/health") return ok({ ok: true, ...about });
    if (path === "/v1/openapi.json") return ok(openApi(about.version, base, !!token));
    if (path === "/v1/guide") return text("text/markdown; charset=utf-8", readFileSync(join(packageRoot(), "AGENTS.md"), "utf8"));
    if (path === "/v1/schema") return ok(documentJsonSchema());
    if (path === "/v1/codes") return ok(CODES);
    if (path === "/v1/templates") return ok(TEMPLATES.map(({ kind, description }) => ({ kind, description })));
    const t = /^\/v1\/templates\/([a-z-]+)$/.exec(path);
    const found = t && template(t[1]!);
    if (found) return ok({ kind: t[1], source: found.text, files: found.assets });
    const f = /^\/files\/([\w-]{32})\/[^/]+$/.exec(path);
    const link = f && links.get(f[1]!);
    if (link && Date.now() <= link.until) {
      res.writeHead(200, { ...headers, ...SAFE, "Content-Type": link.mime, "Content-Length": link.bytes.length, "Content-Disposition": `attachment; filename="${link.name.replace(/[^\w. -]/g, "_")}"` }).end(link.bytes);
      return true;
    }
    return false;
  };

  const server = createServer((req, res) => {
    void (async () => {
      let headers: Record<string, string> = {};
      try {
        const path = new URL(req.url ?? "/", "http://x").pathname;
        headers = admit(req, path);
        if (req.method === "OPTIONS") {
          res.writeHead(204, { ...headers, "Access-Control-Allow-Methods": "GET, POST, DELETE", "Access-Control-Allow-Headers": "Content-Type, Authorization, Mcp-Session-Id, Mcp-Protocol-Version", "Access-Control-Max-Age": "600" }).end();
          return;
        }
        if (path === "/mcp") return await mcp(req, res, headers);
        const op = /^\/v1\/(\w+)$/.exec(path)?.[1];
        if (op && Object.hasOwn(ROUTES, op)) {
          if (req.method !== "POST") throw new HttpError(405, "method_not_allowed", `POST a document to ${path}`, { Allow: "POST" });
          return await rest(op, req, res, headers);
        }
        if (req.method !== "GET" && req.method !== "HEAD") throw new HttpError(404, "not_found", `Nothing at ${path}`);
        if (!get(path, res, headers, baseUrl(req))) throw new HttpError(404, "not_found", `Nothing at ${path}; the API is described at /v1/openapi.json`);
      } catch (e) {
        if (res.headersSent) {
          res.destroy();
          return;
        }
        const known = e instanceof HttpError;
        // The reason for a failure of ours stays here: it can hold paths of this machine.
        if (!known) process.stderr.write(`texwright serve: ${(e as Error).message}\n`);
        if (!req.complete) res.setHeader("Connection", "close");
        reply(res, known ? e.status : 500, { ok: false, error: { code: known ? e.code : "internal", message: known ? e.message : "The server failed on this request" } }, { ...headers, ...(known ? e.headers : {}) });
        req.resume();
      }
    })();
  });
  server.headersTimeout = 15_000;
  server.requestTimeout = 120_000;
  server.maxHeadersCount = 100;
  server.on("close", () => {
    clearInterval(timer);
    links.clear();
    sessions.clear();
    rmSync(home, { recursive: true, force: true });
  });
  return server;
}

/** Rendered HTML and SVG are somebody's document: never sniffed, framed or run as this server's own page. */
const SAFE = { "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store", "Content-Security-Policy": "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:", "Referrer-Policy": "no-referrer" };

function reply(res: ServerResponse, status: number, value: unknown, headers: Record<string, string>): void {
  const text = JSON.stringify(value);
  res.writeHead(status, { ...headers, "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store", "Content-Type": "application/json; charset=utf-8", "Content-Length": Buffer.byteLength(text) });
  res.end(text);
}

/** The API's description, for code generators and agents (OpenAPI 3.1). */
export function openApi(apiVersion: string, base: string, secured: boolean): Record<string, unknown> {
  const json = (schema: unknown, description: string) => ({ description, content: { "application/json": { schema } } });
  const problem = { $ref: "#/components/schemas/Problem" };
  const result = { $ref: "#/components/schemas/Result" };
  const paths: Record<string, unknown> = {
    "/v1/health": { get: { operationId: "health", summary: "Whether the server is up, and its version", security: [], responses: { 200: json({ type: "object" }, "Up") } } },
    "/v1/guide": { get: { operationId: "guide", summary: "How to write documents for texwright", responses: { 200: { description: "Markdown", content: { "text/markdown": { schema: { type: "string" } } } } } } },
    "/v1/templates": { get: { operationId: "templates", summary: "Starter documents", responses: { 200: json({ type: "array", items: { type: "object" } }, "Their kinds") } } },
    "/v1/templates/{kind}": { get: { operationId: "template", summary: "One starter document", parameters: [{ name: "kind", in: "path", required: true, schema: { type: "string", enum: TEMPLATES.map((t) => t.kind) } }], responses: { 200: json({ type: "object" }, "Its source and files"), 404: json(problem, "Unknown kind") } } },
  };
  for (const [op, r] of Object.entries(ROUTES)) {
    paths[`/v1/${op}`] = {
      post: {
        operationId: op,
        summary: r.summary,
        requestBody: { required: true, content: { "application/json": { schema: r.schema } } },
        responses: {
          200: op === "render" ? { description: "The result; `ok` is false when the document has errors", content: { "application/json": { schema: result }, ...Object.fromEntries((["pdf", "html", "docx", "pptx"] as const).map((k) => [MIME[k].split(";")[0], { schema: { type: "string", format: "binary" } }])) } } : json(result, "The result; `ok` is false when the document has errors"),
          400: json(problem, "The request can't be read"),
          413: json(problem, "Too large"),
          503: json(problem, "Busy; try again"),
        },
      },
    };
  }
  return {
    openapi: "3.1.0",
    info: { title: "texwright", version: apiVersion, description: "Documents, slides and Office files from Markdown, LaTeX or JSON, with diagnostics an agent can act on." },
    servers: [{ url: base }],
    ...(secured ? { security: [{ token: [] }] } : {}),
    paths,
    components: {
      ...(secured ? { securitySchemes: { token: { type: "http", scheme: "bearer" } } } : {}),
      schemas: {
        Problem: { type: "object", properties: { ok: { const: false }, error: { type: "object", properties: { code: { type: "string" }, message: { type: "string" } }, required: ["code", "message"] } }, required: ["ok", "error"] },
        Diagnostic: {
          type: "object",
          properties: { code: { type: "string" }, severity: { enum: ["error", "warning", "info"] }, message: { type: "string" }, file: { type: "string" }, line: { type: "integer" }, col: { type: "integer" }, hint: { type: "string" }, fix: { type: "object", properties: { line: { type: "integer" }, col: { type: "integer" }, old: { type: "string" }, new: { type: "string" }, safe: { type: "boolean" } } } },
          required: ["code", "severity", "message"],
        },
        Result: {
          type: "object",
          properties: {
            ok: { type: "boolean" },
            diagnostics: { anyOf: [{ type: "array", items: { $ref: "#/components/schemas/Diagnostic" } }, { type: "string", description: "With compact: one line each" }] },
            file: { type: "object", properties: { name: { type: "string" }, mime: { type: "string" }, base64: { type: "string" } } },
            source: { type: "string", description: "repair: the corrected document" },
          },
          required: ["ok", "diagnostics"],
        },
      },
    },
  };
}

/** Listens until the process is told to stop; resolves once it is listening. */
export async function serve(options: ServeOptions = {}): Promise<{ url: string; server: Server }> {
  const server = createHttpServer(options);
  const host = options.host ?? "127.0.0.1";
  await new Promise<void>((ok, bad) => {
    server.once("error", bad);
    server.listen(options.port ?? 8787, host, ok);
  });
  warmUpIsolated();
  const { port } = server.address() as AddressInfo;
  return { url: `http://${host.includes(":") ? `[${host}]` : host}:${port}`, server };
}

/** A token from a file (one line), so it stays out of command lines and process lists. */
export function readToken(file: string): string {
  if (statSync(resolve(file)).size > 4096) throw new Error("the token file is too large to be one");
  return readFileSync(resolve(file), "utf8").trim();
}
