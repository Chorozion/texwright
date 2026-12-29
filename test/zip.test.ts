/**
 * The ZIP and XML writers Office files are made with.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { inflateRawSync } from "node:zlib";
import { ZipReader } from "../src/ooxml/unzip.js";
import { el, xmlAttr, xmlText } from "../src/ooxml/xml.js";
import { ZipWriter, crc32 } from "../src/ooxml/zip.js";
import { parseXmlStrict } from "./docx-validator.js";

const bytes = (s: string) => new TextEncoder().encode(s);

describe("ZIP writer", () => {
  it("counts the checksum of the specification's example", () => {
    assert.equal(crc32(bytes("123456789")), 0xcbf43926);
    assert.equal(crc32(new Uint8Array()), 0);
  });

  it("gives back what was put in, in order", () => {
    const zip = new ZipWriter();
    const long = "line of text\n".repeat(500);
    zip.add("[Content_Types].xml", "<x/>");
    zip.add("word/document.xml", long);
    zip.add("word/größe.txt", "ü");
    zip.add("word/media/a.png", bytes(long));
    zip.add("empty", "");
    const out = zip.finish();
    const r = new ZipReader(out);
    assert.deepEqual(r.names(), ["[content_types].xml", "word/document.xml", "word/größe.txt", "word/media/a.png", "empty"]);
    assert.equal(r.text("word/document.xml"), long);
    assert.equal(r.text("word/größe.txt"), "ü");
    assert.equal(r.read("empty")!.length, 0);
    assert.ok(out.length < long.length + 1500, "text is deflated, pictures are not packed again");
  });

  it("writes local headers that agree with the directory, by the byte", () => {
    const zip = new ZipWriter();
    zip.add("a.xml", "abc".repeat(100));
    const b = Buffer.from(zip.finish());
    assert.equal(b.readUInt32LE(0), 0x04034b50);
    const packed = b.readUInt32LE(18);
    assert.equal(b.toString("utf8", 30, 35), "a.xml");
    assert.equal(inflateRawSync(b.subarray(35, 35 + packed)).toString(), "abc".repeat(100));
    const dir = 35 + packed;
    assert.equal(b.readUInt32LE(dir), 0x02014b50);
    assert.deepEqual(b.subarray(dir + 6, dir + 30), b.subarray(4, 28));
    assert.equal(b.readUInt32LE(b.length - 6), dir);
  });

  it("gives the same bytes for the same files", () => {
    const make = () => {
      const zip = new ZipWriter();
      zip.add("a", "one");
      return zip.finish();
    };
    assert.deepEqual(make(), make());
  });

  it("refuses names that leave the archive, and a name twice", () => {
    const zip = new ZipWriter();
    for (const name of ["/a", "a/../b", "a\\b", ""]) assert.throws(() => zip.add(name, ""), /bad entry name/);
    zip.add("A.xml", "");
    assert.throws(() => zip.add("a.XML", ""), /twice/);
  });
});

describe("XML text", () => {
  it("escapes markup and drops what XML does not allow", () => {
    assert.equal(xmlText('a<b>&"\u0000\u0008\ufffe'), 'a&lt;b&gt;&amp;"');
    assert.equal(xmlText("x\ud800y \u{1f600}"), "x\ufffdy \u{1f600}");
    assert.equal(xmlAttr('"\t\n'), "&quot;&#9;&#10;");
  });

  it("builds elements that parse back", () => {
    const x = parseXmlStrict(el("a", { b: 'q"<', c: undefined, d: true, e: 0 }, el("f"), false, xmlText("1 < 2")));
    assert.deepEqual(x, { name: "a", attrs: { b: 'q"<', d: "1", e: "0" }, children: [{ name: "f", attrs: {}, children: [] }, "1 < 2"] });
  });
});
