/**
 * Word files as input: what Word, LibreOffice and Google Docs write, what texwright writes itself (tree
 * to Word to tree), what is hostile or damaged, and writing back into the original (`template`).
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import type { Document } from "../src/ast.js";
import { Diagnostics } from "../src/diagnostics.js";
import { type ConvertOptions, convert } from "../src/index.js";
import { ZipReader } from "../src/ooxml/unzip.js";
import { fileContext } from "../src/parse/context.js";
import { parseDocx, readShell } from "../src/parse/docx/index.js";
import { parseLatex } from "../src/parse/latex.js";
import { parseMarkdown } from "../src/parse/markdown.js";
import { renderDocumentDiagrams } from "../src/transform/diagrams.js";
import { numberDocument } from "../src/transform/numbering.js";
import { renderDocumentTikz } from "../src/transform/tikz.js";
import { checkDocx } from "./docx-validator.js";
import { differences, settled } from "./tree.js";
import { HEAD, PNG, type Parts, SPACES, WML, field, germanWord, googleDocs, libreOffice, num, p, picture, style, styled, t, wordFile, zip } from "./wordkit.js";
import { asWord } from "./wordtree.js";

/** dist/src/cli.js, or the bundle named by TEXWRIGHT_CLI. */
const cli = process.env.TEXWRIGHT_CLI ?? resolve(fileURLToPath(import.meta.url), "..", "..", "src", "cli.js");

const made: string[] = [];
after(() => made.forEach((d) => rmSync(d, { recursive: true, force: true })));
const folder = (): string => {
  const d = mkdtempSync(join(tmpdir(), "tw-read-"));
  made.push(d);
  return d;
};

interface Read {
  md: string;
  codes: string[];
  notes: string;
}
async function read(bytes: Uint8Array, opts: Partial<ConvertOptions> = {}): Promise<Read> {
  const r = await convert({ bytes, from: "docx", to: "md", ...opts });
  return { md: String(r.data ?? ""), codes: r.diagnostics.map((d) => d.code), notes: r.diagnostics.map((d) => `${d.message}${d.hint ? ` | ${d.hint}` : ""}`).join("\n") };
}
/** The Markdown after its front matter. */
const text = async (parts: Partial<Parts> & { body: string }): Promise<string> => (await read(wordFile(parts))).md.replace(/^---\n[\s\S]*?\n---\n\n?/, "").trimEnd();
const HEADINGS = [1, 2, 3].map((n) => style(`Heading${n}`, `heading ${n}`)).join("");

describe("Word files from other programs", () => {
  it("reads a German Word report: localized ids, split runs, merged cells, captions, notes", async () => {
    const { md, codes, notes } = await read(germanWord());
    assert.match(md, /^title: Wasserstand im Hafen$/m);
    assert.match(md, /^number-sections: true$/m);
    assert.match(md, /^papersize: a4$/m);
    assert.match(md, /^margin: 2.5cm, 2.5cm, 2cm, 2.5cm$/m);
    assert.match(md, /^# Einleitung$/m);
    assert.match(md, /^Der \*\*Pegel\*\* stieg um 12 cm\[\^1\], siehe \[die Messreihe\]\(https:\/\/example\.org\/pegel\)\.$/m);
    assert.match(md, /^\[\^1\]: Gemessen am Pegel Nord\.$/m);
    assert.match(md, /\\caption\{Wasserstände in Metern\}/);
    assert.match(md, /\\multirow\{2\}\{\*\}\{Nord\}/);
    assert.match(md, /\\multicolumn\{2\}\{l\}\{beide 4,2\}/);
    assert.match(md, /^- Pumpen prüfen\n- Tor schließen$/m);
    assert.match(md, /^!\[Das Hafenbecken\]\(.*\)\{width=33% alt="Karte des Hafens"\}$/m);
    assert.deepEqual([...new Set(codes)], ["DOCX002"]);
    assert.match(notes, /1 picture is linked, not stored in the file, and was not fetched/);
    assert.match(notes, /1 macro project was left out/);
    assert.match(notes, /1 header or footer was more than a line of text .*\| .*template/);
    assert.doesNotMatch(md + notes, /tracker|secret|Vorlagen/);
  });

  it("reads LibreOffice and Google Docs output without a complaint", async () => {
    const a = await read(libreOffice());
    assert.deepEqual(a.codes, []);
    assert.match(a.md, /^# Setup$/m);
    assert.match(a.md, /^1\. Open the first valve$[\s\S]*\\item Wait[\s\S]*^2\. Start the pump$/m);
    assert.match(a.md, /^4\. Close it again$/m, "the list that starts at 4");
    assert.match(a.md, /^Table: Flow rates$/m);
    assert.match(a.md, /^```\npump --start\npump --stop\n```$/m);
    assert.match(a.md, /^> Never run it dry\.$/m);
    const b = await read(googleDocs());
    assert.deepEqual(b.codes, []);
    assert.equal(b.md, "---\ntitle: Trip plan\npage-numbers: none\n---\n\n# Day one\n\nTake the *early* train; see the [plan](https://example.com/plan).\n\n- Tickets\n- Water\n\n| Item  | Cost |\n|-------|------|\n| Train | 40   |\n");
  });

  it("reads strict files, and files without styles, numbering or content types of use", async () => {
    const strict = (x: string) => x.replace(/schemas\.openxmlformats\.org\/(\w+)\/2006/g, "purl.oclc.org/ooxml/$1");
    const old = new ZipReader(germanWord());
    const files = Object.fromEntries([...old.names()].map((n) => [n, /\.(xml|rels)$/.test(n) && !/Content_Types/.test(n) ? strict(old.text(n)!).replace(/purl\.oclc\.org\/ooxml\/package/g, "schemas.openxmlformats.org/package/2006") : old.read(n)!]));
    assert.equal((await read(zip(files))).md, (await read(germanWord())).md);
    const bare = zip({ "word/document.xml": `<w:document xmlns:w="${WML}"><w:body>${p("Only this.")}</w:body></w:document>` });
    assert.match((await read(bare)).md, /Only this\./);
  });

  it("takes the newer half of compatibility blocks once, and the text of controls, tags and smart tags", async () => {
    const box = (s: string) => `<w:txbxContent>${p(s)}</w:txbxContent>`;
    const { md, notes } = await read(
      wordFile({
        body:
          p(`${t("Before ")}<w:r><mc:AlternateContent><mc:Choice Requires="wps"><w:drawing><wp:anchor><a:graphic><a:graphicData uri="x"><wps:wsp><wps:txbx>${box("Aside")}</wps:txbx></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></mc:Choice><mc:Fallback><w:pict><v:shape><v:textbox>${box("Aside")}</v:textbox></v:shape></w:pict></mc:Fallback></mc:AlternateContent></w:r>${t("after")}`) +
          p(`<w:sdt><w:sdtContent>${t("con")}</w:sdtContent></w:sdt><w:smartTag w:element="x">${t("trol")}</w:smartTag><w:bookmarkStart w:id="1" w:name="a"/>${t("led")}<w:bookmarkEnd w:id="1"/>`),
      }),
    );
    assert.equal(md.match(/Aside/g)?.length, 1);
    assert.match(notes, /1 text box/);
    assert.match(md, /controlled/);
  });

  it("reads tracked changes as accepted, and says what a file has that Markdown has no place for", async () => {
    const { md, codes, notes } = await read(
      wordFile({
        styles: HEADINGS,
        rels: [["comments", "comments.xml"]],
        files: { "word/comments.xml": `${HEAD}<w:comments ${SPACES}><w:comment w:id="0" w:author="Someone">${p("Private remark")}</w:comment></w:comments>` },
        body:
          styled("Heading1", "Terms") +
          p(`${t("Pay in ")}<w:del w:id="1" w:author="A"><w:r><w:delText>thirty</w:delText></w:r></w:del><w:ins w:id="2" w:author="A">${t("sixty")}</w:ins>${t(" days")}<w:commentRangeStart w:id="0"/><w:r><w:commentReference w:id="0"/></w:r>${t(".")}`) +
          p(`<w:r><w:object><o:OLEObject Type="Embed" ProgID="Excel.Sheet.12" r:id="rId9"/></w:object></w:r>`) +
          p(`<w:r><w:drawing><wp:inline><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/diagram"><dgm:relIds xmlns:dgm="http://schemas.openxmlformats.org/drawingml/2006/diagram" r:dm="rId8"/></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`),
      }),
    );
    assert.match(md, /^Pay in sixty days\.$/m);
    assert.doesNotMatch(md + notes, /thirty|Private remark/);
    assert.match(notes, /tracked changes? w(as|ere) read as accepted.*paragraph 2, under "Terms"/);
    assert.match(notes, /1 comment/);
    assert.match(notes, /SmartArt/);
    assert.match(notes, /embedded object/i);
    assert.ok(codes.every((c) => /^DOCX00[23]$/.test(c)));
  });

  it("merges runs, leaves out empty paragraphs, and keeps emphasis off the spaces around it", async () => {
    assert.equal(await text({ body: p(`${t("a ", "<w:b/>")}${t("bold", "<w:b/>")}${t(" end")}`) + p("") + p("") + p("Next") }), "**a bold** end\n\nNext");
    assert.equal(await text({ body: p(`${t("H")}${t("2", '<w:vertAlign w:val="subscript"/>')}${t("O, ")}${t("struck", "<w:strike/>")}`) }), "H~2~O, ~~struck~~");
  });

  it("takes bold lines as headings only where a file has no headings, and says so", async () => {
    const lines = p(t("Scope", "<w:b/>")) + p("First text.") + p(t("Costs", "<w:b/>")) + p("Second text.");
    const guess = await read(wordFile({ body: lines }));
    assert.match(guess.md, /^# Scope$[\s\S]*^# Costs$/m);
    assert.ok(guess.codes.includes("DOCX003"));
    const sure = await read(wordFile({ styles: HEADINGS, body: styled("Heading1", "Real") + lines }));
    assert.match(sure.md, /^\*\*Scope\*\*$/m);
    assert.ok(!sure.codes.includes("DOCX003"));
  });

  it("reads formulas, references to captions, and typed links", async () => {
    const md = await text({
      styles: HEADINGS + style("Caption", "caption"),
      body:
        p(`${t("With ")}<m:oMath><m:sSup><m:e><m:r><m:t>x</m:t></m:r></m:e><m:sup><m:r><m:t>2</m:t></m:r></m:sup></m:sSup></m:oMath>${t(", see ")}${field("REF _Ref9 \\h", "Table 1")}${t(".")}`) +
        styled("Caption", `<w:bookmarkStart w:id="3" w:name="_Ref9"/>${t("Table ")}${field("SEQ Table", "1")}<w:bookmarkEnd w:id="3"/>${t(". Loads")}`) +
        `<w:tbl><w:tr><w:tc>${p(t("a", "<w:b/>"))}</w:tc><w:tc>${p(t("b", "<w:b/>"))}</w:tc></w:tr><w:tr><w:tc>${p("1")}</w:tc><w:tc>${p("2")}</w:tc></w:tr></w:tbl>` +
        p(field('HYPERLINK "https://example.org/a"', "there")),
    });
    assert.match(md, /^With \$x\^2\$, see @tbl:loads\.$/m);
    assert.match(md, /^Table: Loads \{#tbl:loads\}$/m);
    assert.match(md, /^\[there\]\(https:\/\/example\.org\/a\)$/m);
  });

  it("takes the title from the properties only where the page has none", async () => {
    const core = "<dc:title>Annual figures</dc:title>";
    assert.match((await read(wordFile({ core, body: p("Text") }))).md, /^pagetitle: Annual figures$/m);
    const both = await read(wordFile({ core, styles: style("Title", "Title"), body: styled("Title", "Figures") + p("Text") }));
    assert.match(both.md, /^title: Figures$/m);
    assert.doesNotMatch(both.md, /pagetitle/);
    assert.doesNotMatch((await read(wordFile({ core: "<dc:title>Microsoft Word - draft7.docx</dc:title>", body: p("Text") }))).md, /draft7/);
  });
});

describe("Word files of our own", () => {
  // Each differs for a reason that is in the file: a wedding program of raw <div>s and <sub> in a table, an equation
  // of \intertext, \qedhere in an align, a label where LaTeX has none, a slide's frame, \hfill between two boxes.
  const known = /a.09-community|c.19-wedding|b.01-tsp|c.07-inequal|01-article-mathtools|17-math-zoo|26-memoir|slides.lecture/;
  const files = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(d, e.name)) : /\.(md|tex)$/.test(e.name) ? [join(d, e.name)] : []));

  it("a document comes back from Word as it went in", async () => {
    const all = ["examples", "bench/corpus", "templates", "test/latex-stress"].flatMap(files).filter((f) => !known.test(f));
    assert.ok(all.length > 100);
    const bad: string[] = [];
    for (const f of all) {
      const source = readFileSync(f, "utf8");
      const ctx = fileContext(f, new Diagnostics());
      const latex = f.endsWith(".tex");
      const before = settled(latex ? parseLatex(source, ctx) : parseMarkdown(source, ctx));
      if (latex) before.meta.numberSections ??= true;
      const out = await convert({ input: f, to: "docx" });
      const diagnostics = new Diagnostics();
      const again = parseDocx(out.data as Uint8Array, { diagnostics });
      const draw = (d: Document): Document => {
        renderDocumentDiagrams(d, new Diagnostics(), "x");
        renderDocumentTikz(d, new Diagnostics(), "x", (path) => ctx.readFile(path));
        numberDocument(d, new Diagnostics());
        return d;
      };
      const [a, b] = [asWord(draw(before)), asWord(draw(again))];
      const diff = differences(a, b).filter((x) => !/^\.date/.test(x));
      if (diff.length || diagnostics.items.some((d) => !/header or footer/.test(d.message))) bad.push(`${f}: ${diff.slice(0, 3).join("\n    ")} ${diagnostics.items.map((d) => d.message).join("; ")}`);
    }
    assert.deepEqual(bad, []);
  });

  it("citations print what they did, and are live again with the bibliography", async () => {
    const dir = folder();
    writeFileSync(join(dir, "r.bib"), "@book{evans2010, author={Lawrence C. Evans}, title={Equations}, year=2010, publisher={AMS}}\n");
    const source = (s: string) => `---\nbibliography: r.bib\ncitation-style: ${s}\n---\n\n@evans2010 agrees [@evans2010, p. 4].\n`;
    const docx = async (s: string) => (await convert({ source: source(s), baseDir: dir, to: "docx" })).data as Uint8Array;
    const numeric = await read(await docx("numeric"));
    assert.match(numeric.md, /^Evans \[@evans2010\] agrees \[@evans2010, p\. 4\]\.$/m);
    assert.deepEqual(numeric.codes, []);
    const words = await read(await docx("author-year"));
    assert.match(words.md, /^\[Evans \(2010\)\]\(#ref-evans2010\) agrees \[\(Evans 2010, p\. 4\)\]\(#ref-evans2010\)\.$/m);
    assert.match(words.notes, /2 citations by author and year are now text.*--bibliography/);
    const live = await read(await docx("author-year"), { meta: { bibliography: ["r.bib"] }, baseDir: dir });
    assert.match(live.md, /^@evans2010 agrees \[@evans2010, p\. 4\]\.$/m);
    assert.match(live.md, /^citation-style: author-year$/m);
  });
});

describe("Word files nobody should trust", () => {
  const quick = async (bytes: Uint8Array, ms = 6000): Promise<Read> => {
    const start = performance.now();
    const r = await read(bytes);
    assert.ok(performance.now() - start < ms, `${Math.round(performance.now() - start)} ms`);
    return r;
  };

  it("styles and numbering that go in circles, and missing ones", async () => {
    const loop = style("A", "A", '<w:basedOn w:val="B"/><w:link w:val="B"/>') + style("B", "B", '<w:basedOn w:val="A"/>') + style("C", "C", '<w:basedOn w:val="C"/>');
    const { md } = await quick(
      wordFile({
        styles: loop + style("L", "L", `<w:pPr>${num(1)}</w:pPr>`, "numbering"),
        numbering: '<w:abstractNum w:abstractNumId="0"><w:numStyleLink w:val="L"/></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>',
        body: styled("A", "one") + styled("C", "two") + styled("Nowhere", "three") + p("four", num(1)) + p("five", num(99999999)) + p("six", '<w:numPr><w:ilvl w:val="4000000000"/><w:numId w:val="1"/></w:numPr>'),
      }),
    );
    for (const w of ["one", "two", "three", "four", "five", "six"]) assert.match(md, new RegExp(w));
    const chain = Array.from({ length: 20_000 }, (_, k) => style(`S${k}`, `S${k}`, `<w:basedOn w:val="S${k + 1}"/>`)).join("");
    await quick(wordFile({ styles: chain, body: Array.from({ length: 200 }, (_, k) => styled(`S${k * 100}`, "x")).join("") }));
  });

  it("tables too wide, too long or merged beyond reason", async () => {
    const span = '<w:tbl><w:tr><w:tc><w:tcPr><w:gridSpan w:val="2000000000"/></w:tcPr>' + p("wide") + '</w:tc></w:tr><w:tr><w:trPr><w:gridBefore w:val="1999999999"/></w:trPr><w:tc>' + p("late") + "</w:tc></w:tr></w:tbl>";
    const { md } = await quick(wordFile({ body: span }));
    assert.match(md, /wide/);
    assert.match(md, /late/);
    const row = `<w:tr>${"<w:tc><w:p/></w:tc>".repeat(1000)}</w:tr>`;
    const big = await quick(wordFile({ body: `<w:tbl>${row.repeat(1000)}</w:tbl>` }), 20_000);
    assert.ok(big.codes.every((c) => /^DOCX/.test(c)), big.codes.join());
  });

  it("nesting without an end, fields without an end, a million runs", async () => {
    const deep = `${"<w:sdt><w:sdtContent>".repeat(5000)}${p("in")}${"</w:sdtContent></w:sdt>".repeat(5000)}`;
    assert.ok((await quick(wordFile({ body: deep }))).codes.includes("DOCX001"));
    const tables = `${"<w:tbl><w:tr><w:tc>".repeat(60)}${p("core")}${"</w:tc></w:tr></w:tbl>".repeat(60)}`;
    assert.match((await quick(wordFile({ body: tables }))).md, /core/);
    const open = '<w:r><w:fldChar w:fldCharType="begin"/></w:r>'.repeat(5000);
    assert.match((await quick(wordFile({ body: p(`${open}${t("still here")}`) }))).md, /still here/);
    assert.equal((await quick(wordFile({ body: p(t("ab").repeat(100_000)) }), 15_000)).md.match(/ab/g)?.length, 100_000);
  });

  it("follows no address out of the file, and names every picture itself", async () => {
    const dir = folder();
    const bytes = wordFile({
      rels: [["image", "../../../evil.png"], ["image", "file:///etc/passwd", true], ["image", "media/..%2f..%2fout.png"], ["hyperlink", "javascript:alert(1)", true]],
      files: { "evil.png": PNG, "word/media/..%2f..%2fout.png": PNG },
      body: p(picture("rId1", "one")) + p(picture("rId2", "two", "link")) + p(picture("rId3", "three")) + p(`<w:hyperlink r:id="rId4">${t("press")}</w:hyperlink>`),
    });
    const out = join(dir, "x.md");
    const r = await convert({ bytes, from: "docx", to: "md", output: out });
    assert.deepEqual(readdirSync(dir).sort(), ["x-media", "x.md"]);
    assert.ok(readdirSync(join(dir, "x-media")).every((n) => /^image\d+\.png$/.test(n)));
    assert.match(r.diagnostics.map((d) => d.message).join("\n"), /linked, not stored/);
    assert.doesNotMatch(readFileSync(out, "utf8"), /passwd|evil|%2f/);
    const html = String((await convert({ bytes, from: "docx", to: "html" })).data);
    assert.doesNotMatch(html, /href="javascript/i);
  });

  it("says what a file is when it is not a Word file", async () => {
    for (const bytes of [new Uint8Array(0), Buffer.from("just text"), Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), zip({ "xl/workbook.xml": "<workbook/>" }), zip({ "word/document.xml": "<w:document" })]) {
      const r = await convert({ bytes, from: "docx", to: "md" });
      assert.equal(r.ok, false);
      assert.deepEqual(r.diagnostics.map((d) => d.code), ["DOCX001"]);
    }
  });

  it("damaged bytes and damaged XML end in a diagnostic, never in an exception", async () => {
    let seed = 7;
    const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const original = germanWord();
    const old = new ZipReader(original);
    const parts = Object.fromEntries([...old.names()].map((n) => [n, old.read(n)!]));
    const xml = Object.keys(parts).filter((n) => /\.(xml|rels)$/.test(n) && n !== "[Content_Types].xml");
    const run = async (bytes: Uint8Array) => {
      const r = await convert({ bytes, from: "docx", to: "md" });
      assert.ok(r.diagnostics.every((d) => d.code !== "INT001"), JSON.stringify(r.diagnostics));
      const back = await convert({ source: "# A\n\ntext\n", to: "docx", template: bytes });
      assert.ok(back.diagnostics.every((d) => d.code !== "INT001"), JSON.stringify(back.diagnostics));
    };
    for (let k = 0; k < 150; k++) {
      const bytes = Uint8Array.from(original);
      for (let n = 1 + random(6); n; n--) bytes[random(bytes.length)] = random(256);
      await run(k % 5 ? bytes : bytes.slice(0, random(bytes.length)));
    }
    for (let k = 0; k < 250; k++) {
      const name = xml[random(xml.length)]!;
      const tags = Buffer.from(parts[name]!).toString("utf8").split(/(?=<)/);
      for (let n = 1 + random(3); n; n--) {
        const [a, b] = [random(tags.length), random(tags.length)];
        if (!tags[a] || !tags[b]) continue;
        const how = random(4);
        if (how === 0) tags.splice(a, 1);
        else if (how === 1) [tags[a], tags[b]] = [tags[b]!, tags[a]!];
        else if (how === 2) tags[a] = tags[b]!;
        else tags[a] = tags[a]!.replace(/"[^"]*"/, `"${["-1", "99999999999", "", "NaN", "rId1", "Titel"][random(6)]}"`);
      }
      await run(zip({ ...parts, [name]: tags.join("") }));
    }
  });
});

describe("Writing into the original (template)", () => {
  it("keeps styles, theme, lists, header, footer, page and settings, and takes nothing that reaches out", async () => {
    const original = germanWord();
    const shell = readShell(original);
    assert.equal(shell.styleId("heading", 1), "berschrift1");
    assert.equal(shell.numbered(1), true);
    assert.deepEqual(shell.labels, { figure: "Abbildung", table: "Tabelle" });
    const dir = folder();
    const file = join(dir, "original.docx");
    writeFileSync(file, original);
    await convert({ input: file, to: "md", output: join(dir, "edit.md") });
    const edited = readFileSync(join(dir, "edit.md"), "utf8").replace("stieg um 12 cm", "stieg um 15 cm");
    writeFileSync(join(dir, "edit.md"), `${edited}\n> Neu: ein Zitat, siehe $x^2$.\n`);
    const r = await convert({ input: join(dir, "edit.md"), to: "docx", template: file, output: join(dir, "new.docx") });
    assert.deepEqual(r.diagnostics, []);
    const bytes = new Uint8Array(readFileSync(join(dir, "new.docx")));
    const [was, now] = [new ZipReader(original), new ZipReader(bytes)];
    for (const same of ["word/theme/theme1.xml", "word/footer1.xml", "customXml/item1.xml"]) assert.deepEqual(now.read(same), was.read(same), same);
    // Nothing the package checks find that they do not find in the original.
    const own = new Set(checkDocx(original).problems);
    assert.deepEqual(checkDocx(bytes).problems.filter((x) => !own.has(x)), []);
    const all = [...now.names()].filter((n) => /\.(xml|rels)$/.test(n)).map((n) => now.text(n)!).join("\n");
    assert.doesNotMatch(all, /attachedTemplate|tracker\.example|srv\/share|Zählpixel|vbaProject/);
    assert.ok(![...now.names()].some((n) => /vba/i.test(n)));
    assert.match(now.text("word/header1.xml")!, /Intranet/);
    const document = now.text("word/document.xml")!;
    assert.match(document, /<w:pStyle w:val="berschrift1"\/>/);
    assert.match(document, /<w:pStyle w:val="Titel"\/>/);
    assert.match(document, /<w:tblStyle w:val="Tabellenraster"\/>/);
    assert.match(document, />Tabelle <\/w:t>/);
    assert.doesNotMatch(document, /w:val="(Heading1|Title|DocumentTable|Caption)"/);
    const styles = now.text("word/styles.xml")!;
    assert.ok(styles.startsWith(was.text("word/styles.xml")!.replace(/<\/w:styles>\s*$/, "")), "the original's styles come first, unchanged");
    assert.match(styles, /<w:style w:type="paragraph" w:styleId="Quote">/);
    const again = await read(bytes);
    assert.match(again.md, /stieg um 15 cm/);
    assert.match(again.md, /^> Neu: ein Zitat, siehe \$x\^2\$\.$/m);
    assert.equal(again.md.replace(/\n> Neu.*\n/, ""), (await read(original)).md.replace("12 cm", "15 cm"));
  });

  it("running text gets the style it had, also from LibreOffice, and a file without a theme gets no theme fonts", async () => {
    for (const original of [libreOffice(), googleDocs()]) {
      const first = await read(original);
      const r = await convert({ source: `${first.md}\n::: note\nMind the gap.\n:::\n`, to: "docx", template: original });
      const bytes = r.data as Uint8Array;
      const own = new Set(checkDocx(original).problems);
      assert.deepEqual(checkDocx(bytes).problems.filter((x) => !own.has(x)), []);
      assert.doesNotMatch(new ZipReader(bytes).text("word/styles.xml")!, /asciiTheme|themeColor/);
      assert.ok((await read(bytes)).md.startsWith(first.md.trimEnd()));
    }
    const doc = new ZipReader((await convert({ source: "One.\n\nTwo.\n", to: "docx", template: libreOffice() })).data as Uint8Array).text("word/document.xml")!;
    assert.equal(doc.match(/<w:pStyle w:val="BodyText"\/>/g)?.length, 2);
  });

  it("numbers headings the original does not number, and leaves off numbers it would add", async () => {
    const num1 = (await convert({ source: "---\nnumber-sections: true\n---\n\n# A\n\ntext\n", to: "docx", template: googleDocs() })).data as Uint8Array;
    assert.match(new ZipReader(num1).text("word/document.xml")!, /<w:pStyle w:val="Heading1"\/><w:numPr><w:ilvl w:val="0"\/><w:numId w:val="[1-9]\d*"\/>/);
    const num0 = (await convert({ source: "# A\n\ntext\n", to: "docx", template: germanWord() })).data as Uint8Array;
    assert.match(new ZipReader(num0).text("word/document.xml")!, /<w:pStyle w:val="berschrift1"\/><w:numPr><w:ilvl w:val="0"\/><w:numId w:val="0"\/>/);
  });

  it("says when the front matter asks for another page, when the file is no template, and when it would be overwritten", async () => {
    const other = await convert({ source: "---\nmargin: 1cm\nfooter: Mine\n---\n\ntext\n", to: "docx", template: germanWord() });
    assert.deepEqual(other.diagnostics.map((d) => d.code), ["OFF002"]);
    assert.match(other.diagnostics[0]!.message, /margin, footer in the front matter are not used/);
    const none = await convert({ source: "text", to: "docx", template: Buffer.from("no zip") });
    assert.equal(none.ok, false);
    assert.equal(none.data, undefined);
    assert.deepEqual(none.diagnostics.map((d) => d.code), ["DOCX001"]);
    const file = join(folder(), "a.docx");
    writeFileSync(file, germanWord());
    const over = await convert({ source: "text", to: "docx", template: file, output: file });
    assert.deepEqual(over.diagnostics.map((d) => d.code), ["IO001"]);
    assert.ok(readFileSync(file).equals(germanWord()));
  });

  it("the whole of a rich document fits into a stranger's file", async () => {
    const own = new Set(checkDocx(germanWord()).problems);
    for (const f of ["examples/showcase/showcase.md", "templates/report.md", "bench/corpus/b/01-tsp-heuristic.tex"]) {
      const [plain, into] = [await convert({ input: f, to: "docx" }), await convert({ input: f, to: "docx", template: germanWord() })].map((r) => r.data as Uint8Array) as [Uint8Array, Uint8Array];
      assert.deepEqual(checkDocx(into).problems.filter((x) => !own.has(x)), [], f);
      const tree = (b: Uint8Array) => (asWord(parseDocx(b, { diagnostics: new Diagnostics() })) as { blocks: unknown }).blocks;
      assert.deepEqual(differences(tree(plain), tree(into)), [], f);
    }
  });
});

describe("Word input and Markdown output, from outside", () => {
  it("writes the pictures beside the Markdown, and never over its own input", async () => {
    const dir = folder();
    writeFileSync(join(dir, "in.docx"), germanWord());
    const r = await convert({ input: join(dir, "in.docx"), to: "md", output: join(dir, "in.md") });
    assert.equal(r.ok, true);
    assert.deepEqual(readdirSync(join(dir, "in-media")), ["image1.png"]);
    assert.deepEqual(readFileSync(join(dir, "in-media", "image1.png")), PNG);
    assert.match(readFileSync(join(dir, "in.md"), "utf8"), /\(in-media\/image1\.png\)/);
    const self = await convert({ input: join(dir, "in.md"), to: "md", output: join(dir, "in.md") });
    assert.deepEqual(self.diagnostics.map((d) => d.code), ["IO001"]);
    assert.ok(existsSync(join(dir, "in.docx")));
    const pdf = await convert({ input: join(dir, "in.docx"), to: "pdf" });
    assert.equal(pdf.ok, true, JSON.stringify(pdf.diagnostics));
    assert.equal(pdf.stats.pages, 1);
  });


  it("from the command line: to Markdown and back into the original, and the refusals", () => {
    const dir = folder();
    writeFileSync(join(dir, "in.docx"), germanWord());
    const run = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { cwd: dir, encoding: "utf8" });
    assert.equal(run("in.docx", "-t", "md").status, 0);
    assert.ok(existsSync(join(dir, "in.md")));
    const back = run("in.md", "-o", "back.docx", "--template", "in.docx");
    assert.equal(back.status, 0, back.stderr);
    assert.ok(readShell(readFileSync(join(dir, "back.docx"))).styleIds.has("berschrift1"));
    const pdf = run("in.md", "-o", "x.pdf", "--template", "in.docx");
    assert.equal(pdf.status, 2);
    assert.match(pdf.stderr, /--template is for Word output/);
    const gone = run("in.md", "-o", "y.docx", "--template", "gone.docx");
    assert.equal(gone.status, 1);
    assert.ok(!existsSync(join(dir, "y.docx")));
    const fix = run("repair", "in.docx");
    assert.notEqual(fix.status, 0);
    assert.ok(readFileSync(join(dir, "in.docx")).equals(germanWord()));
  });
});
