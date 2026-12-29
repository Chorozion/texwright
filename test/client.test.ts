/**
 * The JavaScript client against a real local server.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { Texwright, TexwrightError } from "../src/client.js";
import { createHttpServer } from "../src/server.js";

const token = "a-token-for-this-test";

describe("JavaScript client", () => {
  let server: Server;
  let tw: Texwright;
  let url = "";
  before(async () => {
    server = createHttpServer({ token });
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    tw = new Texwright({ url, token });
  });
  after(() => new Promise((ok) => (server.close(ok), server.closeAllConnections())));

  it("renders to bytes, with files as bytes", async () => {
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
    const r = await tw.render("# Hi\n\n![A dot](a.png)", { files: { "a.png": png }, maxPages: 3 });
    assert.deepEqual([r.ok, r.diagnostics, r.mime, r.stats?.pages], [true, [], "application/pdf", 1]);
    assert.equal(Buffer.from(r.bytes!.subarray(0, 5)).toString(), "%PDF-");
  });

  it("returns a document's problems, and repairs them", async () => {
    const source = "# Intro {#sec:intro}\n\nSee @sec:intr.";
    assert.equal((await tw.check(source)).diagnostics[0]?.code, "REF001");
    const r = await tw.repair(source, { to: "html" });
    assert.match(r.source, /@sec:intro\./);
    assert.equal(r.fixed.length, 1);
    assert.match(Buffer.from(r.bytes!).toString(), /<html/);
  });

  it("previews, outlines and hands out templates", async () => {
    const p = await tw.preview("# One", { dpi: 50 });
    assert.equal(p.pageCount, 1);
    assert.equal(Buffer.from(p.pages[0]!.png.subarray(1, 4)).toString(), "PNG");
    assert.ok((await tw.outline("# One")).outline);
    assert.equal((await tw.report("# One\n\nSee @fig:none.")).report!.pass, false);
    assert.match((await tw.template("memo")).source, /^---/);
  });

  it("throws when the server can't be reached or refuses", async () => {
    const code = (c: string, status: number) => (e: unknown) => e instanceof TexwrightError && e.code === c && e.status === status;
    await assert.rejects(new Texwright({ url }).check("x"), code("unauthorized", 401));
    await assert.rejects(new Texwright({ url: "http://127.0.0.1:9" }).health(), code("unreachable", 0));
    await assert.rejects(tw.render("x", { to: "exe" as "pdf" }), code("bad_request", 400));
  });
});
