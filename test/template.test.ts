/**
 * Reading Office packages, and making brands from company templates.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { documentBrand } from "../src/brand.js";
import { Diagnostics } from "../src/diagnostics.js";
import { resolvePart } from "../src/ooxml/package.js";
import { brandFromTemplate } from "../src/ooxml/template.js";
import { ZipReader } from "../src/ooxml/unzip.js";
import { ZipError } from "../src/ooxml/ziperror.js";
import { ZipWriter } from "../src/ooxml/zip.js";

const enc = new TextEncoder();
function pack(parts: Record<string, string | Uint8Array>): Uint8Array {
  const zip = new ZipWriter();
  for (const [name, data] of Object.entries(parts)) zip.add(name, typeof data === "string" ? enc.encode(data) : data);
  return zip.finish();
}
const rel = (list: [string, string, string, string?][]) =>
  `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${list.map(([id, type, target, mode]) => `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"${mode ? ` TargetMode="${mode}"` : ""}/>`).join("")}</Relationships>`;

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const NS = 'xmlns:a="http://a" xmlns:p="http://p" xmlns:r="http://r" xmlns:w="http://w" xmlns:wp="http://wp"';
const theme = `<a:theme ${NS}><a:themeElements><a:clrScheme name="x"><a:dk1><a:sysClr val="windowText" lastClr="101820"/></a:dk1><a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="12343B"/></a:dk2><a:lt2><a:srgbClr val="EEF3F4"/></a:lt2><a:accent1><a:srgbClr val="0A5C36"/></a:accent1><a:accent2><a:srgbClr val="D9480F"/></a:accent2><a:accent3><a:srgbClr val="FFE066"/></a:accent3><a:hlink><a:srgbClr val="0563C1"/></a:hlink></a:clrScheme><a:fontScheme name="x"><a:majorFont><a:latin typeface="Poppins"/></a:majorFont><a:minorFont><a:latin typeface="Inter"/></a:minorFont></a:fontScheme></a:themeElements></a:theme>`;
const pic = (id: string, cx: number, cy: number, name: string) => `<p:pic><p:nvPicPr><p:cNvPr id="4" name="${name}"/></p:nvPicPr><p:blipFill><a:blip r:embed="${id}"/></p:blipFill><p:spPr><a:xfrm><a:off x="100" y="100"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm></p:spPr></p:pic>`;
const ph = (type: string, text: string) => `<p:sp><p:nvSpPr><p:nvPr><p:ph type="${type}"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp>`;

const slides = (over: Record<string, string | Uint8Array> = {}) =>
  pack({
    "_rels/.rels": rel([["rId1", "officeDocument", "ppt/presentation.xml"]]),
    "ppt/presentation.xml": `<p:presentation ${NS}><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId7"/></p:sldMasterIdLst><p:sldSz cx="12192000" cy="6858000"/></p:presentation>`,
    "ppt/_rels/presentation.xml.rels": rel([["rId7", "slideMaster", "slideMasters/slideMaster1.xml"]]),
    "ppt/slideMasters/slideMaster1.xml": `<p:sldMaster ${NS}><p:cSld><p:spTree>${pic("rId3", 12000000, 6800000, "Background")}${pic("rId4", 1270000, 635000, "Acme logo")}${ph("ftr", "Acme internal")}</p:spTree></p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1"/><p:txStyles><p:titleStyle><a:lvl1pPr><a:defRPr sz="3600"><a:solidFill><a:schemeClr val="accent1"/></a:solidFill></a:defRPr></a:lvl1pPr></p:titleStyle><p:bodyStyle><a:lvl1pPr><a:defRPr sz="2000"/></a:lvl1pPr></p:bodyStyle></p:txStyles></p:sldMaster>`,
    "ppt/slideMasters/_rels/slideMaster1.xml.rels": rel([["rId1", "slideLayout", "../slideLayouts/slideLayout1.xml"], ["rId2", "theme", "../theme/theme1.xml"], ["rId3", "image", "../media/bg.jpg"], ["rId4", "image", "../media/image2.png"], ["rId5", "image", "http://example.com/x.png", "External"]]),
    "ppt/slideLayouts/slideLayout1.xml": `<p:sldLayout ${NS} type="title"><p:cSld><p:bg><p:bgPr><a:solidFill><a:schemeClr val="tx2"/></a:solidFill></p:bgPr></p:bg><p:spTree>${ph("sldNum", "4")}</p:spTree></p:cSld></p:sldLayout>`,
    "ppt/theme/theme1.xml": theme,
    "ppt/media/image2.png": PNG,
    ...over,
  });

const word = () =>
  pack({
    "_rels/.rels": rel([["rId1", "officeDocument", "/word/document.xml"]]),
    "word/document.xml": `<w:document ${NS}><w:body><w:p/><w:sectPr><w:headerReference w:type="default" r:id="rId4"/><w:footerReference w:type="default" r:id="rId5"/><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:left="1440" w:right="1440"/></w:sectPr></w:body></w:document>`,
    "word/_rels/document.xml.rels": rel([["rId1", "styles", "styles.xml"], ["rId2", "theme", "theme/theme1.xml"], ["rId4", "header", "header1.xml"], ["rId5", "footer", "footer1.xml"]]),
    "word/styles.xml": `<w:styles ${NS}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:asciiTheme="minorHAnsi"/><w:sz w:val="21"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1"><w:name w:val="Normal"/></w:style><w:style w:type="paragraph"><w:name w:val="heading 1"/><w:rPr><w:rFonts w:asciiTheme="majorHAnsi"/><w:color w:val="7A1F3D"/></w:rPr></w:style></w:styles>`,
    "word/theme/theme1.xml": theme,
    "word/header1.xml": `<w:hdr ${NS}><w:p><w:r><w:t>Confidential</w:t></w:r><w:r><w:drawing><wp:inline><wp:extent cx="1270000" cy="508000"/><wp:docPr id="1" name="Picture 1" descr="Company logo"/><a:graphic><a:graphicData><p:pic><p:blipFill><a:blip r:embed="rId1"/></p:blipFill></p:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p></w:hdr>`,
    "word/_rels/header1.xml.rels": rel([["rId1", "image", "media/image1.png"]]),
    "word/media/image1.png": PNG,
    "word/footer1.xml": `<w:ftr ${NS}><w:p><w:r><w:t>Page </w:t></w:r><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>PAGE</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>3</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p></w:ftr>`,
  });

/** The imported brand read back the way a document would. */
function load(made: ReturnType<typeof brandFromTemplate>) {
  const dir = mkdtempSync(join(tmpdir(), "tw-template-"));
  try {
    writeFileSync(join(dir, "acme.yaml"), made.yaml);
    for (const f of made.files) writeFileSync(join(dir, f.name), f.bytes);
    const diagnostics = new Diagnostics();
    const brand = documentBrand("acme.yaml", { extra: {} } as never, { baseDir: dir, allowPaths: [], allowNet: false } as never, diagnostics, () => undefined);
    return { brand, problems: diagnostics.items.filter((d) => d.code !== "FONT002") };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("brands from templates", () => {
  it("PowerPoint: colors, faces, sizes, footer, logo", () => {
    const made = brandFromTemplate(slides(), "C:\\x\\Acme Template.potx");
    const { brand, problems } = load(made);
    assert.deepEqual(problems, []);
    assert.equal(brand.name, "Acme");
    const { primary, accent, secondary, text, background, surface, link } = brand.colors;
    assert.deepEqual({ primary, accent, secondary, text, background, surface, link }, { primary: "#0a5c36", accent: "#d9480f", secondary: "#12343b", text: "#101820", background: "#ffffff", surface: "#eef3f4", link: "#0563c1" });
    assert.deepEqual([brand.fonts.names.heading, brand.fonts.names.body], ["Poppins", "Inter"]);
    assert.deepEqual([brand.slides.size, brand.slides.titleSize, brand.slides.bodySize, brand.slides.footer, brand.slides.numbers, brand.slides.titleStyle], ["16:9", 36, 20, "Acme internal", true, "dark"]);
    assert.equal(brand.logo?.width, 100);
    assert.deepEqual([...brand.logo!.bytes], [...PNG]);
    assert.deepEqual(made.notes, []);
  });

  it("a title layout that swaps light and dark is a dark one", () => {
    const layout = (over: string) => brandFromTemplate(slides({ "ppt/slideLayouts/slideLayout1.xml": `<p:sldLayout ${NS} type="title"><p:cSld/>${over}</p:sldLayout>` }), "a.potx").yaml;
    assert.match(layout('<p:clrMapOvr><a:overrideClrMapping bg1="dk2" tx1="lt1" bg2="dk1" tx2="lt2"/></p:clrMapOvr>'), /title-style: dark/);
    assert.match(layout("<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>"), /title-style: light/);
  });

  it("Word: page, styles, header, logo, and no page number in the footer text", () => {
    const { brand, problems } = load(brandFromTemplate(word(), "acme.dotx"));
    assert.deepEqual(problems, []);
    assert.equal(brand.colors.primary, "#7a1f3d");
    assert.deepEqual([brand.fonts.names.heading, brand.fonts.names.body], ["Poppins", "Inter"]);
    const yaml = brandFromTemplate(word(), "acme.dotx").yaml;
    assert.match(yaml, /papersize: a4\n {2}margin: 1in\n {2}fontsize: 10.5pt\n {2}header: "Confidential"\n$/);
    assert.equal(brand.logo?.width, 100);
  });

  it("text in a template can't break out of its line", () => {
    const evil = slides({ "ppt/slideLayouts/slideLayout1.xml": `<p:sldLayout ${NS}>${ph("ftr", "x")}</p:sldLayout>`, "ppt/theme/theme1.xml": theme.replace("Poppins", "x&quot;&#10;logo: /etc/passwd") });
    const made = brandFromTemplate(evil, "a\nlogo: b.pptx");
    assert.doesNotMatch(made.yaml, /^logo: /m);
    assert.deepEqual(load(made).problems, []);
  });

  it("says what is wrong with a file it can't use", () => {
    const cases: [Uint8Array, RegExp][] = [
      [enc.encode("hello"), /not a ZIP/],
      [Uint8Array.from([0xd0, 0xcf, 0x11, 0xe0, ...new Array(600).fill(0)]), /old Office file/],
      [pack({ "a.txt": "x" }), /not a Word or PowerPoint/],
      [slides({ "ppt/slideMasters/slideMaster1.xml": "<p:sldMaster" }), /not readable XML/],
      [slides({ "ppt/_rels/presentation.xml.rels": rel([]) }), /no slide master/],
    ];
    for (const [bytes, message] of cases) assert.throws(() => brandFromTemplate(bytes, "x.pptx"), (e: Error) => e instanceof ZipError && message.test(e.message));
  });
});

describe("ZIP reader", () => {
  it("reads back what the writer packs", () => {
    const z = new ZipReader(pack({ "a/B.xml": "<x/>".repeat(500), "ü.txt": "ü" }));
    assert.equal(z.text("A/b.XML"), "<x/>".repeat(500));
    assert.equal(z.text("ü.txt"), "ü");
    assert.equal(z.read("nope"), undefined);
  });

  it("stops at its limits, and at a size that lies", () => {
    const big = pack({ "a.txt": "x".repeat(100_000) });
    assert.throws(() => new ZipReader(big, { entryBytes: 1000 }).read("a.txt"), ZipError);
    assert.throws(() => new ZipReader(big, { totalBytes: 1000 }).read("a.txt"), ZipError);
    assert.throws(() => new ZipReader(big, { entries: 0 }), ZipError);
    // The directory claims ten bytes for what unpacks to 100,000.
    const lie = big.slice();
    const at = Buffer.from(lie).lastIndexOf(Buffer.from([0x50, 0x4b, 1, 2]));
    new DataView(lie.buffer, lie.byteOffset).setUint32(at + 24, 10, true);
    assert.throws(() => new ZipReader(lie).read("a.txt"), ZipError);
  });

  it("survives damage anywhere: a ZipError or the right bytes", () => {
    const good = slides();
    let seed = 7;
    const next = (n: number) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
    for (let i = 0; i < 1500; i++) {
      const bad = i % 3 ? good.slice() : good.slice(0, next(good.length));
      if (i % 3) for (let k = 0; k <= i % 4; k++) bad[next(bad.length)] = next(256);
      try {
        brandFromTemplate(bad, "x.pptx");
      } catch (e) {
        assert.ok(e instanceof ZipError, (e as Error).stack);
      }
    }
  });

  it("resolves parts inside the package only", () => {
    assert.equal(resolvePart("ppt/slides/s1.xml", "../media/a.png"), "ppt/media/a.png");
    assert.equal(resolvePart("ppt/a.xml", "/word/b.xml"), "word/b.xml");
    assert.equal(resolvePart("a.xml", "../../../etc/passwd"), "etc/passwd");
  });
});
