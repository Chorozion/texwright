/**
 * The file cache: what it may answer from memory and what it must read again.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { check } from "../src/index.js";
import { readBytes } from "../src/util/files.js";

const dir = mkdtempSync(join(tmpdir(), "texwright-files-"));
after(() => rmSync(dir, { recursive: true, force: true }));
const text = (p: string) => Buffer.from(readBytes(p)).toString("utf8");
/** Longer than a file must have rested before it is kept. */
const rest = () => new Promise((r) => setTimeout(r, 3300));

describe("the file cache", () => {
  test("a rested file is answered from memory; any change to it is seen", async () => {
    const p = join(dir, "a.txt");
    const q = join(dir, "b.txt");
    writeFileSync(p, "one");
    writeFileSync(q, "six");
    await rest();
    const first = readBytes(p);
    assert.equal(readBytes(p), first);
    // The same length, with the old time put back: the record's own time still tells.
    writeFileSync(p, "two");
    const old = new Date(Date.now() - 60_000);
    utimesSync(p, old, old);
    assert.equal(text(p), "two");
    // Another file moved into its place.
    renameSync(q, p);
    assert.equal(text(p), "six");
    rmSync(p);
    assert.throws(() => readBytes(p), /ENOENT/);
  });
  test("a file just written is never kept, so quick rewrites are all seen", () => {
    const p = join(dir, "quick.txt");
    for (let i = 0; i < 300; i++) {
      writeFileSync(p, String(1000 + i));
      assert.equal(text(p), String(1000 + i));
    }
  });
  test("a folder is refused as before, and a document edited in place is read again", async () => {
    mkdirSync(join(dir, "sub"));
    assert.throws(() => readBytes(join(dir, "sub")), /EISDIR|EACCES|EPERM/);
    const p = join(dir, "d.md");
    writeFileSync(p, "See @fig:a.\n");
    await rest();
    const codes = () => check({ input: p }).diagnostics.map((d) => d.code);
    assert.ok(codes().includes("REF001"));
    assert.ok(codes().includes("REF001"));
    writeFileSync(p, "See nothing.\n");
    assert.deepEqual(codes().filter((c) => c === "REF001"), []);
  });
});
