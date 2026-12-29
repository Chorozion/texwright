/**
 * Brand files: reading, filling in, finding, staying inside the folders, and what they change in
 * PDF and HTML.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { DEFAULT_BRAND, documentBrand, listBrands, svgSize } from "../src/brand.js";
import { Diagnostics } from "../src/diagnostics.js";
import { check, convert, preview } from "../src/index.js";

const made: string[] = [];
after(() => made.forEach((d) => rmSync(d, { recursive: true, force: true })));

function folder(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "tw-brand-"));
  made.push(dir);
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(dir, name, ".."), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  return dir;
}

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 40"><rect width="120" height="40" fill="#123456"/></svg>';

function read(yaml: string, extra: Record<string, string> = {}) {
  const baseDir = folder({ "acme.yaml": yaml, ...extra });
  const diagnostics = new Diagnostics();
  const brand = documentBrand("acme", {}, { baseDir, allowPaths: [], allowNet: false, embed: false }, diagnostics);
  return { brand, items: diagnostics.sorted(), baseDir };
}

describe("brand files", () => {
  it("fills in what the file leaves out, readably", () => {
    const { brand, items } = read('name: Acme\ncolors:\n  primary: "#0a5c36"\n');
    assert.deepEqual(items, []);
    assert.equal(brand.name, "Acme");
    assert.equal(brand.colors.primary, "#0a5c36");
    assert.equal(brand.colors.onPrimary, "#ffffff");
    for (const c of [brand.colors.surface, brand.colors.rule, brand.colors.muted, ...brand.colors.chart]) assert.match(c, /^#[0-9a-f]{6}$/);
    assert.equal(brand.slides.bodySize, DEFAULT_BRAND.slides.bodySize);
  });

  it("picks dark text on a light main color, and light text on a dark page", () => {
    assert.equal(read('colors:\n  primary: "#ffd400"\n').brand.colors.onPrimary, "#111111");
    const dark = read('colors:\n  background: "#0b1220"\n').brand.colors;
    assert.equal(dark.text, "#f2f5f8");
  });

  it("reads color spellings", () => {
    const c = read("colors:\n  primary: rgb(10, 92, 54)\n  accent: teal\n  text: '#123'\n").brand.colors;
    assert.equal(c.primary, "#0a5c36");
    assert.equal(c.accent, "#008080");
    assert.equal(c.text, "#112233");
  });

  it("reports a bad color at its line, and keeps going", () => {
    const { brand, items } = read('name: Acme\ncolors:\n  primary: "#12"\n  accent: "#c2571a"\n');
    assert.deepEqual(items.map((d) => [d.code, d.file, d.line]), [["BRAND002", "acme.yaml", 3]]);
    assert.equal(brand.colors.accent, "#c2571a");
  });

  it("explains a color YAML read as a comment", () => {
    const { items } = read("colors:\n  primary: #0a5c36\n");
    assert.equal(items[0]?.code, "BRAND002");
    assert.match(items[0]!.hint!, /quotes/);
    assert.equal(items[0]!.line, 2);
  });

  it("suggests the setting a misspelt key meant", () => {
    const { items } = read('colors:\n  primry: "#0a5c36"\nslides:\n  title-style: drak\n');
    const [a, b] = items;
    assert.deepEqual([a!.fix?.old, a!.fix?.new, a!.line], ["primry", "primary", 2]);
    assert.deepEqual([b!.fix?.old, b!.fix?.new, b!.line], ["drak", "dark", 4]);
  });

  it("warns when text would be hard to read", () => {
    const { items } = read('colors:\n  text: "#bbbbbb"\n');
    assert.ok(items.some((d) => d.code === "A11Y002" && d.line === 2));
  });

  it("checks page and slide settings", () => {
    const { brand, items } = read("document:\n  papersize: a4\n  margin: wide\nslides:\n  size: 4x3\n  body-size: 18\n  min-size: 30\n");
    assert.equal(brand.document.paper, "a4");
    assert.equal(brand.slides.size, "4:3");
    assert.equal(brand.slides.minSize, 18);
    assert.deepEqual(items.map((d) => d.code), ["BRAND002", "BRAND002"]);
    assert.equal(items[0]!.line, 3);
  });

  it("reads a logo beside the file, and suggests one with a near name", () => {
    const ok = read("logo:\n  file: logo.svg\n  width: 1in\n", { "logo.svg": SVG }).brand;
    assert.deepEqual(ok.logo?.natural, [120, 40]);
    assert.equal(ok.logo?.width, 72);
    const near = read("logo: lgo.svg\n", { "logo.svg": SVG }).items[0]!;
    assert.deepEqual([near.code, near.fix?.old, near.fix?.new], ["BRAND002", "lgo.svg", "logo.svg"]);
  });

  it("never reads a logo or brand outside the document's folders", () => {
    const outer = folder({ "secret.svg": SVG, "other.yaml": "name: Other\n", "doc/acme.yaml": "logo: ../secret.svg\n" });
    const images = { baseDir: join(outer, "doc"), allowPaths: [], allowNet: false, embed: false };
    const d = new Diagnostics();
    assert.equal(documentBrand("acme", {}, images, d).logo, undefined);
    assert.match(d.sorted()[0]!.message, /outside/);
    const d2 = new Diagnostics();
    assert.equal(documentBrand("../other.yaml", {}, images, d2), DEFAULT_BRAND);
    assert.match(d2.sorted()[0]!.message, /outside/);
    for (const spec of ["//host/share/x.yaml", "\\\\host\\share\\x.yaml"]) {
      const d3 = new Diagnostics();
      assert.equal(documentBrand(spec, {}, images, d3), DEFAULT_BRAND);
      assert.equal(d3.sorted()[0]!.code, "BRAND001");
    }
  });

  it("never throws, whatever the file holds", () => {
    for (const text of ["", "[1, 2]", "colors: 3", "colors: [a]", "fonts: {heading: [1]}", "logo: {file: {a: 1}}", "document: x", "slides: {size: [1], numbers: {}}", ":\n  - :", "\u0000\u0001", "name: {a: b}", "colors: {chart: [1, null, {}]}", "constructor: 1\n__proto__: {a: 1}"]) {
      const { brand } = read(text);
      assert.match(brand.colors.primary, /^#[0-9a-f]{6}$/, text);
    }
  });

  it("finds bundled brands, and all of them are clean", () => {
    assert.ok(listBrands().includes("slate"));
    for (const name of listBrands()) {
      const d = new Diagnostics();
      const b = documentBrand(name, {}, { baseDir: folder({}), allowPaths: [], allowNet: false, embed: false }, d);
      assert.notEqual(b, DEFAULT_BRAND);
      assert.deepEqual(d.sorted(), [], name);
    }
  });

  it("says where it looked, with a near name", () => {
    const r = check({ source: "---\nbrand: slte\n---\n\nText.\n" });
    const d = r.diagnostics.find((x) => x.code === "BRAND001")!;
    assert.deepEqual([d.line, d.fix?.new], [2, "slate"]);
  });

  it("hands out a starter file that reads clean", async () => {
    const { template } = await import("../src/templates.js");
    const text = template("brand")!.text;
    assert.deepEqual(read(text).items, []);
    // The commented settings are real ones too.
    const all = text.replace(/^( *)# ((?:  )?[a-z-]+:.*)$/gm, "$1$2").replace(/^logo:[\s\S]*?width: .*$/m, "");
    assert.deepEqual(read(all).items.filter((d) => d.code !== "FONT002"), []);
  });

  it("measures SVGs with units, a viewBox, or neither", () => {
    assert.deepEqual(svgSize('<svg width="2in" height="96">'), { width: 192, height: 96 });
    assert.deepEqual(svgSize('<svg width="100%" viewBox="0 0 30 10">'), { width: 30, height: 10 });
    assert.equal(svgSize("<svg>"), undefined);
  });
});

describe("brands in documents", () => {
  const doc = "---\ntitle: Report\nbrand: acme\n---\n\n# First\n\nText with a [link](https://example.com).\n\n| a | b |\n|---|---|\n| 1 | 2 |\n";
  const brand = 'colors:\n  primary: "#0a5c36"\nlogo: logo.svg\ndocument:\n  papersize: a5\n  footer: Internal\n';

  it("colors the HTML and embeds the logo", async () => {
    const baseDir = folder({ "acme.yaml": brand, "logo.svg": SVG });
    const r = await convert({ source: doc, baseDir, to: "html" });
    assert.ok(r.ok);
    const html = String(r.data);
    assert.match(html, /--tw-accent:#0a5c36/);
    assert.match(html, /class="tw-brand-logo" src="data:image\/svg\+xml;base64,/);
    assert.match(html, /tw-brand-footer">Internal</);
  });

  it("uses the brand's paper unless the document or an option says otherwise", () => {
    const baseDir = folder({ "acme.yaml": brand, "logo.svg": SVG });
    const width = (o: object, source = doc) => preview({ source, baseDir, dpi: 72, ...o }).pages[0]!.width;
    assert.equal(width({}), 420);
    assert.equal(width({}, doc.replace("brand: acme", "brand: acme\npapersize: a4")), 596);
    assert.equal(width({ paper: "letter" }), 612);
  });

  it("changes nothing when no brand is asked for", async () => {
    const plain = doc.replace("brand: acme\n", "");
    const a = String((await convert({ source: plain, to: "html" })).data);
    assert.doesNotMatch(a, /tw-brand/);
    const b = String((await convert({ source: plain, to: "html", brand: "default" })).data);
    assert.equal(a, b);
  });
});
