/**
 * The HTTP server: the REST API, MCP over HTTP, and who and what it refuses.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { type IncomingHttpHeaders, type Server, request } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { after, before, describe, it } from "node:test";
import { type ServeOptions, createHttpServer, safeName } from "../src/server.js";
import { germanWord } from "./wordkit.js";

interface Answer {
  status: number;
  headers: IncomingHttpHeaders;
  bytes: Buffer;
  json: () => any;
}

const open: Server[] = [];
async function start(options: ServeOptions = {}): Promise<number> {
  const server = createHttpServer({ port: 0, ...options });
  open.push(server);
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  return (server.address() as AddressInfo).port;
}
after(() => Promise.all(open.map((s) => new Promise((ok) => (s.close(ok), s.closeAllConnections())))));

function call(port: number, path: string, body?: unknown, headers: Record<string, string> = {}, method = body === undefined ? "GET" : "POST"): Promise<Answer> {
  return new Promise((ok, bad) => {
    const data = body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body);
    const req = request({ port, host: "127.0.0.1", path, method, headers: { ...(data === undefined ? {} : { "Content-Type": "application/json" }), ...headers } }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => {
        const bytes = Buffer.concat(chunks);
        ok({ status: res.statusCode!, headers: res.headers, bytes, json: () => JSON.parse(bytes.toString("utf8")) });
      });
    });
    req.on("error", bad);
    req.end(data);
  });
}

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

describe("REST API", () => {
  let port = 0;
  before(async () => {
    port = await start();
  });

  it("renders to JSON with the file inside, and to the bare file when asked", async () => {
    const a = await call(port, "/v1/render", { source: "# Hi\n\nText." });
    assert.equal(a.status, 200);
    const r = a.json();
    assert.equal(r.ok, true);
    assert.equal(r.file.mime, "application/pdf");
    assert.equal(Buffer.from(r.file.base64, "base64").subarray(0, 5).toString(), "%PDF-");
    assert.equal(r.stats.pages, 1);
    const b = await call(port, "/v1/render", { source: "# Hi" }, { Accept: "application/pdf" });
    assert.equal(b.headers["content-type"], "application/pdf");
    assert.equal(b.headers["x-texwright-errors"], "0");
    assert.equal(b.bytes.subarray(0, 5).toString(), "%PDF-");
  });

  it("takes a Word file in base64 and gives Markdown with its pictures", async () => {
    const r = (await call(port, "/v1/render", { source: Buffer.from(germanWord()).toString("base64"), format: "docx", to: "md" })).json();
    assert.equal(r.ok, true, JSON.stringify(r.diagnostics));
    assert.match(Buffer.from(r.file.base64, "base64").toString("utf8"), /^# Einleitung$/m);
    assert.deepEqual(Object.keys(r.files), ["output-media/image1.png"]);
    assert.equal((await call(port, "/v1/repair", { source: "UEs=", format: "docx" })).status, 400);
  });

  it("uses files sent with the request, text and binary, in folders", async () => {
    const files = { "img/dot.png": { base64: PNG }, "refs.bib": "@book{k, author={A. Knuth}, title={T}, year={1984}}", "brands/acme.yaml": 'colors: {primary: "#0a5c36"}' };
    const r = (await call(port, "/v1/check", { source: "---\nbibliography: refs.bib\nbrand: acme\n---\n\n![A dot](img/dot.png)\n\nSee [@k].", files })).json();
    assert.deepEqual(r, { ok: true, diagnostics: [] });
  });

  it("reports problems with lines, and never a path of this machine", async () => {
    const r = await call(port, "/v1/render", { source: "See @sec:nope and ![x](gone.png)." });
    const text = r.bytes.toString();
    assert.match(text, /"REF001"/);
    assert.match(text, /"line":1/);
    assert.doesNotMatch(text, /texwright-serve-|[A-Z]:\\\\|\/tmp\//);
  });

  it("previews, outlines and repairs", async () => {
    const p = (await call(port, "/v1/preview", { source: "# One\n\nText", dpi: 50 })).json();
    assert.equal(Buffer.from(p.pages[0].png_base64, "base64").subarray(1, 4).toString(), "PNG");
    assert.equal((await call(port, "/v1/outline", { source: "# One" })).json().ok, true);
    const fixed = (await call(port, "/v1/repair", { source: "# Intro {#sec:intro}\n\nSee @sec:intr." })).json();
    assert.match(fixed.source, /@sec:intro\./);
    assert.equal(fixed.file.name, "document.pdf");
    assert.equal(fixed.fixed.length, 1);
  });

  it("reports on the drawn pages", async () => {
    const good = (await call(port, "/v1/report", { source: "---\ntitle: A\nlang: en\n---\n\n# One\n\nText." })).json();
    assert.equal(good.ok, true);
    assert.equal(good.report.score, 100);
    const bad = (await call(port, "/v1/report", { source: "# One\n\nSee @fig:none.", strictness: "draft" })).json();
    assert.equal(bad.ok, false);
    assert.ok(bad.report.findings.some((f: { code: string; severity: string }) => f.code === "REF001" && f.severity === "error"));
    assert.doesNotMatch(JSON.stringify(bad), /texwright-serve-/);
    assert.equal((await call(port, "/v1/report", { source: "x", strictness: "hard" })).status, 400);
  });

  it("describes itself", async () => {
    const api = (await call(port, "/v1/openapi.json")).json();
    assert.equal(api.openapi, "3.1.0");
    for (const op of ["render", "check", "preview", "outline", "report", "repair"]) assert.ok(api.paths[`/v1/${op}`].post.requestBody);
    assert.equal((await call(port, "/v1/health")).json().name, "texwright");
    assert.ok((await call(port, "/v1/templates")).json().length > 5);
    assert.match((await call(port, "/v1/templates/memo")).json().source, /^---/);
    assert.match((await call(port, "/v1/guide")).bytes.toString(), /texwright/);
  });

  it("answers bad requests with a code and a reason", async () => {
    const cases: [string, unknown, Record<string, string>, number, string][] = [
      ["/v1/render", "{nope", {}, 400, "bad_json"],
      ["/v1/render", {}, {}, 400, "bad_request"],
      ["/v1/render", { source: "x", to: "exe" }, {}, 400, "bad_request"],
      ["/v1/render", { source: "x", output: "C:/x" }, {}, 400, "bad_request"],
      ["/v1/render", { source: "x" }, { "Content-Type": "text/plain" }, 415, "not_json"],
      ["/v1/nothing", { source: "x" }, {}, 404, "not_found"],
    ];
    for (const [path, body, headers, status, code] of cases) {
      const a = await call(port, path, body, headers);
      assert.deepEqual([a.status, a.json().error.code], [status, code], path);
    }
    assert.equal((await call(port, "/v1/render")).status, 405);
  });

  it("leaves nothing behind", async () => {
    await call(port, "/v1/render", { source: "# x" });
    const homes = readdirSync(tmpdir()).filter((n) => n.startsWith("texwright-serve-"));
    for (const h of homes) assert.deepEqual(existsSync(`${tmpdir()}/${h}`) ? readdirSync(`${tmpdir()}/${h}`).filter((n) => n.startsWith("r-")) : [], []);
  });
});

describe("what the server refuses", () => {
  it("file names that leave the request's folder", async () => {
    for (const bad of ["../x", "a/../../x", "/etc/x", "C:\\x", "C:x", "a\\..\\..\\x", "", ".", "con", "NUL.txt", "a/aux.png", "x:stream", "a\u0000b", "a.", "a ", "a//b", "x".repeat(300)]) assert.equal(safeName(bad), undefined, JSON.stringify(bad));
    assert.equal(safeName("img\\a b.png"), "img/a b.png");
    const port = await start();
    const a = await call(port, "/v1/check", { source: "x", files: { "../../evil.md": "x" } });
    assert.deepEqual([a.status, a.json().error.code], [400, "bad_file_name"]);
    assert.equal((await call(port, "/v1/check", { source: "x", files: { a: "1", "a/b": "2" } })).status, 400);
    assert.equal((await call(port, "/v1/check", { source: "x", files: { "Document.md": "1" } })).status, 400);
  });

  it("documents that name files of this machine", async () => {
    const port = await start();
    const r = await call(port, "/v1/render", { source: `\\documentclass{article}\\begin{document}\\input{${process.cwd().replace(/\\/g, "/")}/package.json}\\end{document}`, format: "latex", to: "html" });
    const body = r.json();
    assert.doesNotMatch(Buffer.from(body.file?.base64 ?? "", "base64").toString(), /devDependencies/);
  });

  it("another address without a token, and a short token", () => {
    assert.throws(() => createHttpServer({ host: "0.0.0.0" }), /token/);
    assert.throws(() => createHttpServer({ host: "192.168.1.5" }), /token/);
    assert.throws(() => createHttpServer({ token: "short" }), /16/);
  });

  it("callers without the token", async () => {
    const token = "correct-horse-battery";
    const port = await start({ token });
    assert.equal((await call(port, "/v1/check", { source: "x" })).status, 401);
    assert.equal((await call(port, "/mcp", { jsonrpc: "2.0", id: 1, method: "initialize" })).status, 401);
    assert.equal((await call(port, "/v1/check", { source: "x" }, { Authorization: "Bearer wrong-horse-battery" })).status, 401);
    assert.equal((await call(port, "/v1/check", { source: "x" }, { Authorization: `Bearer ${token}` })).status, 200);
    assert.equal((await call(port, "/v1/health")).status, 200);
  });

  it("web pages from elsewhere, and rebound host names", async () => {
    const port = await start({ origins: ["https://app.example.com"] });
    assert.equal((await call(port, "/v1/check", { source: "x" }, { Origin: "https://evil.example" })).status, 403);
    assert.equal((await call(port, "/v1/check", { source: "x" }, { Origin: "null" })).status, 403);
    assert.equal((await call(port, "/v1/health", undefined, { Host: "evil.example:80" })).status, 403);
    const ok = await call(port, "/v1/check", { source: "x" }, { Origin: "https://app.example.com" });
    assert.equal(ok.headers["access-control-allow-origin"], "https://app.example.com");
    assert.equal((await call(port, "/v1/check", undefined, { Origin: "https://app.example.com" }, "OPTIONS")).status, 204);
  });

  it("requests past the size limit", async () => {
    const port = await start({ maxBody: 1000 });
    assert.equal((await call(port, "/v1/check", { source: "x".repeat(2000) })).status, 413);
  });

  it("more work than it can queue", async () => {
    const port = await start({ concurrency: 1 });
    // Long enough that the first is still at work when the last arrives: a fast machine is through twelve small ones before a queue forms.
    const long = "A paragraph with *some* words and $x^2$.\n\n".repeat(8000);
    const answers = await Promise.all(Array.from({ length: 12 }, (_, i) => call(port, "/v1/check", { source: `run ${i}\n\n${long}` })));
    const busy = answers.filter((a) => a.status === 503);
    assert.ok(busy.length >= 1 && busy.length <= 8, `${busy.length} refused`);
    assert.equal(busy[0]!.headers["retry-after"], "2");
    assert.equal((await call(port, "/v1/check", { source: "after" })).status, 200);
  });
});

describe("MCP over HTTP", () => {
  const rpc = (id: number, method: string, params: object = {}) => ({ jsonrpc: "2.0", id, method, params });

  it("keeps a workspace per session and hands out links to files", async () => {
    const port = await start();
    const hello = await call(port, "/mcp", rpc(1, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } }));
    const session = { "Mcp-Session-Id": hello.headers["mcp-session-id"] as string };
    assert.ok(session["Mcp-Session-Id"].length >= 32);
    assert.equal((await call(port, "/mcp", { jsonrpc: "2.0", method: "notifications/initialized" }, session)).status, 202);
    const made = await call(port, "/mcp", rpc(2, "tools/call", { name: "new_document", arguments: { kind: "memo", path: "memo.md" } }), session);
    assert.equal(made.json().result.isError, false);
    const done = await call(port, "/mcp", rpc(3, "tools/call", { name: "render_document", arguments: { path: "memo.md" } }), session);
    const result = JSON.parse(done.json().result.content[0].text);
    assert.equal(result.ok, true);
    assert.equal(result.output, "memo.pdf");
    const url = new URL(result.url);
    const file = await call(port, url.pathname);
    assert.equal(file.bytes.subarray(0, 5).toString(), "%PDF-");
    assert.equal((await call(port, url.pathname.replace(/files\/./, "files/_"))).status, 404);

    // Another session sees none of it.
    const other = await call(port, "/mcp", rpc(1, "initialize", {}));
    const peek = await call(port, "/mcp", rpc(2, "tools/call", { name: "check_document", arguments: { path: "memo.md" } }), { "Mcp-Session-Id": other.headers["mcp-session-id"] as string });
    assert.equal(peek.json().result.isError, true);

    assert.equal((await call(port, "/mcp", undefined, session, "DELETE")).status, 204);
    assert.equal((await call(port, "/mcp", rpc(4, "ping"), session)).status, 404);
  });

  it("needs a session, and refuses paths outside it", async () => {
    const port = await start();
    assert.equal((await call(port, "/mcp", rpc(1, "tools/list"))).status, 400);
    assert.equal((await call(port, "/mcp")).status, 405);
    const hello = await call(port, "/mcp", rpc(1, "initialize", {}));
    const session = { "Mcp-Session-Id": hello.headers["mcp-session-id"] as string };
    const a = await call(port, "/mcp", rpc(2, "tools/call", { name: "check_document", arguments: { path: "../../x.md" } }), session);
    assert.match(a.bytes.toString(), /PATH001/);
    assert.doesNotMatch(a.bytes.toString(), /texwright-serve-/);
  });
});
