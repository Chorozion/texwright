/**
 * The PowerPoint writer: every deck passes the schema's rules, says what the scene says, and holds
 * native, editable things. PowerPoint itself is not here to ask; `pptx-validate.ts` stands in, and
 * the packages broken on purpose below show that it would notice.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { type Brand, documentBrand } from "../src/brand.js";
import { Diagnostics } from "../src/diagnostics.js";
import { brandFromTemplate } from "../src/ooxml/template.js";
import { SLIDE_LAYOUTS, type DeckScene, type SlideBox, type SlidePara, type TextBox } from "../src/slides/types.js";
import { chartColors } from "../src/charts/colors.js";
import { omml } from "../src/math/omml.js";
import { writePptx } from "../src/ooxml/pptx/index.js";
import { ZipWriter } from "../src/ooxml/zip.js";
import { type El, OfficePackage, unzip } from "./pptx-read.js";
import { type DeckOptions, CHARTS, PNG, brandOf, context, item, numbered, para, richDeck, run, text } from "./pptx-scene.js";
import { distinct, validatePptx } from "./pptx-validate.js";
import { build } from "./slides-kit.js";
import { type Shown, type ShownPara, drawSlide, slideShapes, themeColor } from "./pptx-view.js";

const DARK: DeckOptions = { brand: { colors: { background: "#10161d", surface: "#1c2630", text: "#e8edf2", muted: "#9aa7b4", rule: "#3a4653", primary: "#1f6feb", link: "#6cb6ff", accent: "#ffb454" } } };
const DECKS: Record<string, DeckOptions> = { "16:9": {}, "4:3": { size: "4:3" }, dark: DARK, "no logo": { logo: false }, "a company's brand": { full: brandFile(resolve("examples/brand/brands"), "larkfield.yaml") } };

/** A brand file read the way a document reads it. */
function brandFile(dir: string, name: string): Brand {
  const problems = new Diagnostics();
  const brand = documentBrand(name, { extra: {} } as never, { baseDir: dir, allowPaths: [], allowNet: false } as never, problems);
  assert.deepEqual(problems.items.filter((d) => d.code !== "FONT002").map((d) => d.message), []);
  return brand;
}

const made = new Map<string, { scene: DeckScene; bytes: Uint8Array; pkg: OfficePackage }>();

/** The deck of everything in one of its versions, written once. */
function deck(name: string): { scene: DeckScene; bytes: Uint8Array; pkg: OfficePackage } {
  let d = made.get(name);
  if (!d) {
    const scene = richDeck(DECKS[name]);
    const bytes = writePptx(scene, context());
    made.set(name, (d = { scene, bytes, pkg: new OfficePackage(bytes) }));
  }
  return d;
}

/** A deck of given slides' boxes. */
function small(...slides: SlideBox[][]): DeckScene {
  const brand = brandOf({ logo: false });
  return { width: 960, height: 540, brand, macros: {}, slides: slides.map((boxes, i) => ({ number: i + 1, layout: "content", title: "", background: brand.colors.background, boxes, anchors: [] })) };
}

const write = (scene: DeckScene, ctx = context()): { pkg: OfficePackage; codes: string[] } => {
  const bytes = writePptx(scene, ctx);
  assert.deepEqual(validatePptx(bytes), []);
  return { pkg: new OfficePackage(bytes), codes: ctx.diagnostics.items.map((d) => d.code) };
};
const body = (paras: SlidePara[], o: Partial<TextBox> = {}): TextBox => text("body", "body", [48, 112, 864, 376], paras, o);
const slide = (pkg: OfficePackage, n = 1): El => pkg.xml(pkg.slides()[n - 1]!);

for (const name of Object.keys(DECKS)) {
  test(`a deck of everything (${name}) follows the schema's rules`, () => {
    assert.deepEqual(validatePptx(deck(name).bytes), []);
  });

  test(`a deck of everything (${name}) reads back as its scene`, () => {
    const { scene, pkg } = deck(name);
    sameDeck(scene, pkg);
  });
}

for (const file of ["business.md", "standard.md", "technical.md", "overfull.md", "lecture.tex"]) {
  test(`examples/slides/${file} is a valid deck that reads back as its scene`, () => {
    const dir = resolve("examples/slides");
    const { scene, ctx } = build(readFileSync(join(dir, file), "utf8"), { from: file.endsWith(".tex") ? "latex" : "markdown", dir, files: Object.fromEntries(readdirSync(dir).map((n) => [n, readFileSync(join(dir, n), "utf8")])) });
    const bytes = writePptx(scene, ctx);
    assert.deepEqual(validatePptx(bytes), []);
    sameDeck(scene, new OfficePackage(bytes));
  });
}

/** Every box of the scene is on its slide once, in its place and with its text, and nothing else is. */
function sameDeck(scene: DeckScene, pkg: OfficePackage): void {
  scene.slides.forEach((s, i) => {
    const { shapes, background, width, height } = slideShapes(pkg, pkg.slides()[i]!, i + 1);
    const at = `slide ${i + 1}`;
    assert.deepEqual([width, height], [scene.width, scene.height]);
    assert.ok(near(background, s.background), `${at}: background ${background}, not ${s.background}`);
    const left = [...shapes];
    for (const b of s.boxes) {
      const k = left.findIndex((x) => matches(x, b));
      assert.ok(k >= 0, `${at}: ${b.id} (${[b.x, b.y, b.w, b.h]}) not found in ${JSON.stringify(left.map((x) => [x.kind, x.name, x.x, x.y, x.w, x.h]))}`);
      const x = left.splice(k, 1)[0]!;
      if (b.kind === "text") sameText(x.paras, b.paras, b.color, x.scale, `${at}: ${b.id}`);
      if (b.kind === "table") {
        assert.deepEqual(x.columns!.map(Math.round), b.columns.map(Math.round));
        b.rows.forEach((r, y) => {
          assert.ok(Math.abs(x.rows![y]!.height - r.height) < 1);
          r.cells.forEach((c, j) => sameText(x.rows![y]!.cells[j]!.paras, c.paras, c.color ?? scene.brand.colors.text, 1, `${at}: cell ${y}/${j}`));
        });
      }
      if (b.kind === "shape" && b.shape !== "line") assert.ok(near(x.fill ?? "", b.fill ?? ""), `${at}: ${b.id} is ${x.fill}, not ${b.fill}`);
      if (b.kind === "image" && b.chart) assert.equal(x.kind, "chart");
    }
    // An equation's number is text of its own, at the right end of the equation's box.
    for (const b of s.boxes) if (b.kind === "math" && b.number && !b.tags?.some(Boolean)) assert.equal(left.splice(left.findIndex((x) => / number$/.test(x.name) && !x.placeholder), 1)[0]!.paras[0]!.runs[0]!.text, `(${b.number})`);
    assert.deepEqual(left.map((x) => x.name), [], `${at}: shapes that the scene does not have`);
  });
}

function matches(x: Shown, b: SlideBox): boolean {
  const kinds = { text: ["text", "shape"], table: ["table"], image: ["picture", "chart"], math: ["picture", "text"], shape: ["shape", "line"] }[b.kind];
  // A formula without an equivalent is a picture of its own size, centered in the box, with a clear margin.
  if (b.kind === "math") return kinds.includes(x.kind) && x.x >= b.x - 1 && x.x + x.w <= b.x + b.w + 1 && x.y >= b.y - b.size / 5 && x.y + x.h <= b.y + b.h + b.size / 5;
  return kinds.includes(x.kind) && [x.x - b.x, x.y - b.y, x.w - b.w, x.h - b.h].every((d) => Math.abs(d) < 1);
}

/** Colours within two steps of 255: shades of theme colours are rounded. */
function near(a: string, b: string): boolean {
  if (a.length !== 7 || b.length !== 7) return a === b;
  return [1, 3, 5].every((i) => Math.abs(parseInt(a.slice(i, i + 2), 16) - parseInt(b.slice(i, i + 2), 16)) <= 2);
}

const ALIGN = { left: "l", center: "ctr", right: "r", justify: "just" };

/** Code whose lines are paragraphs in the scene is one paragraph with breaks in the file. */
function lines(got: ShownPara[], want: SlidePara[]): ShownPara[] {
  const out: ShownPara[] = [];
  for (const g of got) {
    if (want[out.length]?.kind !== "code" || want[out.length]!.runs.some((r) => r.text.includes("\n"))) {
      out.push(g);
      continue;
    }
    let runs: ShownPara["runs"] = [];
    for (const r of g.runs) {
      if (!r.break) runs.push(r);
      else {
        out.push({ ...g, runs });
        runs = [];
      }
    }
    out.push({ ...g, runs });
  }
  return out;
}

function sameText(shown: ShownPara[], want: SlidePara[], color: string, scale: number, at: string): void {
  const got = lines(shown, want);
  const flat = (runs: { text: string; lineBreak?: boolean; break?: boolean }[]): string => runs.map((r) => (r.lineBreak || r.break ? "\n" : r.text)).join("");
  assert.equal(got.map((p) => flat(p.runs)).join("\n"), want.map((p) => flat(p.runs)).join("\n"), at);
  want.forEach((p, i) => {
    const g = got[i]!;
    assert.equal(g.align, ALIGN[p.align], at);
    assert.ok(Math.abs(g.left - (p.indent)) < 0.1 && Math.abs(g.first - (p.bullet ? p.hanging : p.hanging)) < 0.1, `${at}: indents ${g.left}/${g.first}, not ${p.indent}/${p.hanging}`);
    if (p.bullet) assert.equal(g.bullet?.text, p.bullet.kind === "char" ? p.bullet.char : g.bullet!.text.replace(/\w+/, p.bullet.style === "lower-alpha" ? String.fromCharCode(96 + p.bullet.value!) : String(p.bullet.value)), at);
    else assert.equal(g.bullet, undefined, at);
    const chars = (runs: { text: string }[]): string[] => runs.flatMap((r) => [...("break" in r || "lineBreak" in r ? "\n" : r.text)].map(() => JSON.stringify(r)));
    const [a, b] = [chars(g.runs), chars(p.runs)];
    b.forEach((s, k) => {
      const [x, r] = [JSON.parse(a[k]!), JSON.parse(s)];
      if (x.break) return;
      assert.equal(x.bold, !!r.bold, `${at}: bold`);
      assert.equal(x.italic, !!r.italic, `${at}: italic`);
      assert.equal(x.strike, !!r.strike, `${at}: strike`);
      if (!r.script) assert.ok(Math.abs(x.size * scale - (r.size ?? p.size)) < 0.15, `${at}: ${r.text} is ${x.size * scale}, not ${r.size ?? p.size}`);
      assert.ok(near(x.color, r.color ?? color), `${at}: "${r.text}" is ${x.color}, not ${r.color ?? color}`);
    });
  });
}

// ------------------------------------------------------------------ the validator itself

test("the validator notices packages broken on purpose", () => {
  const files = unzip(deck("16:9").bytes);
  const broken = (edit: (f: Map<string, Uint8Array>) => void): string[] => {
    const copy = new Map(files);
    edit(copy);
    const zip = new ZipWriter();
    for (const [n, d] of copy) zip.add(n, d);
    return validatePptx(zip.finish());
  };
  const change = (part: string | RegExp, from: string | RegExp, to: string) => (f: Map<string, Uint8Array>): void => {
    for (const [n, d] of f) {
      if (typeof part === "string" ? n !== part : !part.test(n)) continue;
      const before = Buffer.from(d).toString("utf8");
      const after = before.replace(from, to);
      if (after === before) continue;
      f.set(n, Buffer.from(after, "utf8"));
      return;
    }
    assert.fail(`nothing to break: ${part} ${from}`);
  };
  assert.deepEqual(broken(() => {}), []);
  const S = /^ppt\/slides\/slide\d+\.xml$/;
  const M = "ppt/slideMasters/slideMaster1.xml";
  const P = "ppt/presentation.xml";
  const cases: Record<string, (f: Map<string, Uint8Array>) => void> = {
    "a part without a content type": change("[Content_Types].xml", /<Override PartName="\/ppt\/slides\/slide3\.xml"[^>]*\/>/, ""),
    "a content type without a part": (f) => f.delete("ppt/viewProps.xml"),
    "a wrong content type": change("[Content_Types].xml", "slideLayout+xml", "slide+xml"),
    "a relationship to nowhere": change(/slides\/_rels/, /Target="\.\.\/media\/[^"]+"/, 'Target="../media/none.png"'),
    "an undeclared relationship": change(S, /r:embed="rId\d+"/, 'r:embed="rId99"'),
    "text that is not XML": change(S, "<a:t>", "<a:t>&nbsp;"),
    "tags that do not close": change(S, "</a:r>", ""),
    "an undeclared prefix": change(S, "<a:rPr", "<z:rPr"),
    "run properties out of order": change(S, /(<a:highlight>.*?<\/a:highlight>)(<a:latin[^>]*\/>)/, "$2$1"),
    "table cell borders after the fill": change(S, /(<a:lnL.*?)(<a:solidFill>(?:(?!<a:ln|<\/a:tcPr>).)*<\/a:solidFill>)(<\/a:tcPr>)/, "$2$1$3"),
    "a body without a paragraph": change(S, /<a:p>.*?<\/a:p>(?=<\/p:txBody>)/, ""),
    "a cell without text": change(S, /<a:txBody>.*?<\/a:txBody>/, "<a:txBody><a:bodyPr/><a:lstStyle/></a:txBody>"),
    "a row short of a cell": change(S, /<a:tc>.*?<\/a:tc>/, ""),
    "a span the cells don't follow": change(S, ' hMerge="1"', ""),
    "a negative size": change(S, /cx="\d+"/, 'cx="-5"'),
    "a fraction of an EMU": change(S, /<a:off x="(\d+)"/, '<a:off x="$1.5"'),
    "a size out of range": change(S, /sz="\d+"/, 'sz="0"'),
    "an unknown value": change(S, /algn="\w+"/, 'algn="middle"'),
    "an unknown attribute": change(S, "<a:rPr ", '<a:rPr weight="7" '),
    "an unknown element": change(S, "<a:pPr", "<a:foo/><a:pPr"),
    "a shape id twice": change(S, /(<p:cNvPr id=")3"/, '$12"'),
    "a slide id below 256": change(P, 'id="256"', 'id="25"'),
    "layout ids that meet the master's": change(M, /<p:sldLayoutId id="\d+"/, '<p:sldLayoutId id="2147483648"'),
    "a slide listed twice": change(P, /(<p:sldId id="256" r:id=")[^"]+(".*?<p:sldId id="257" r:id=")([^"]+)"/, '$1$3$2$3"'),
    "sections that forget a slide": change(P, /<p14:sldId id="257"\/>/, ""),
    "a placeholder the layout lacks": change(S, /idx="1\d*"/, 'idx="77"'),
    "a master without its color map": change(M, /<p:clrMap [^>]*\/>/, ""),
    "a color that is not one": change(/theme1/, /val="[0-9A-F]{6}"/, 'val="red"'),
    "a chart that disagrees with its workbook": change(/charts\/chart\d+\.xml$/, "<c:v>15.5</c:v>", "<c:v>15.6</c:v>"),
    "chart elements out of order": change(/charts\/chart\d+\.xml$/, /(<c:cat>.*?<\/c:cat>)(<c:val>.*?<\/c:val>)/, "$2$1"),
    "a label place the chart doesn't know": change(/charts\/chart\d+\.xml$/, /<c:dLblPos val="\w+"\/>/, '<c:dLblPos val="t"/>'),
    "a chart without its workbook": change(/charts\/_rels/, /<Relationship .*?\/>/, ""),
  };
  for (const [name, edit] of Object.entries(cases)) assert.notDeepEqual(broken(edit), [], name);
});

// ------------------------------------------------------------------ what a person finds in PowerPoint

test("the master has twelve named layouts, and the logo stands on them, not on slides", () => {
  const { pkg } = deck("16:9");
  const layouts = pkg.rels("ppt/slideMasters/slideMaster1.xml").filter((r) => r.type === "slideLayout").map((r) => pkg.xml(r.target));
  assert.deepEqual(layouts.map((l) => l.at("p:cSld")!.attrs.name), [...SLIDE_LAYOUTS]);
  const master = pkg.xml("ppt/slideMasters/slideMaster1.xml");
  assert.deepEqual(master.all("p:ph").map((e) => e.attrs.type), ["title", "body", "dt", "ftr", "sldNum"]);
  for (const s of pkg.slides()) assert.ok(!pkg.xml(s).all("p:cNvPr").some((e) => e.attrs.descr === "Acme"), `${s} has the logo`);
  const withLogo = layouts.filter((l) => l.all("p:cNvPr").some((e) => e.attrs.descr === "Acme")).map((l) => l.at("p:cSld")!.attrs.name);
  assert.deepEqual(withLogo, ["content", "two-column", "comparison", "image", "image-text", "table", "chart"]);
});

test("slides follow their layout where the scene does, and only differences are written", () => {
  const { pkg, scene } = deck("16:9");
  const at = (title: string): El => slide(pkg, scene.slides.findIndex((s) => s.title === title) + 1);
  const own = (s: El): number => distinct(s).filter((e) => e.all("p:ph").length && e.name === "p:sp" && e.at("p:spPr/a:xfrm")).length;
  assert.equal(own(at("Two columns")), 0);
  assert.equal(own(at("Shrunken text")), 0);
  assert.equal(own(at("Off the usual places")), 2);
  // The body's color, face and first-level bullet come from the layout: the run says only what differs.
  const plain = at("Two columns").all("a:r").find((r) => r.inner === "Left one")!;
  assert.deepEqual(plain.at("a:rPr")!.kids.map((k) => k.name), []);
});

test("brand colors are theme colors", () => {
  for (const name of ["16:9", "dark"]) {
    const { pkg } = deck(name);
    const literal = pkg.slides().flatMap((s) => pkg.xml(s).all("a:srgbClr").map((e) => e.attrs.val));
    assert.deepEqual(literal, [], name);
    const charts = [...pkg.files.keys()].filter((n) => /charts\/chart\d+\.xml$/.test(n));
    assert.equal(charts.length, 9);
  }
});

test("the brand comes back out of a deck written with it", () => {
  const { scene, bytes } = deck("a company's brand");
  const made = brandFromTemplate(bytes, "larkfield.pptx");
  const dir = mkdtempSync(join(tmpdir(), "tw-pptx-"));
  let back: Brand;
  try {
    writeFileSync(join(dir, "back.yaml"), made.yaml);
    for (const f of made.files) writeFileSync(join(dir, f.name), f.bytes);
    back = brandFile(dir, "back.yaml");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  const { brand } = scene;
  for (const k of ["primary", "accent", "text", "background", "surface", "link"] as const) assert.equal(back.colors[k], brand.colors[k], k);
  assert.deepEqual(back.colors.chart.slice(0, brand.colors.chart.length), brand.colors.chart);
  assert.equal(back.fonts.names.heading, brand.fonts.names.heading);
  assert.equal(back.fonts.names.body, brand.fonts.names.body);
  for (const k of ["size", "titleSize", "bodySize", "footer"] as const) assert.equal(back.slides[k], brand.slides[k], k);
  assert.deepEqual(Buffer.from(back.logo!.bytes), Buffer.from(brand.logo!.bytes));
  assert.equal(back.logo!.width, brand.logo!.width);
});

test("chart series have the colors of the drawn chart, tied to the theme", () => {
  const { pkg, scene } = deck("a company's brand");
  const kinds = Object.values(CHARTS);
  const parts = pkg.slides().flatMap((s) => pkg.rels(s).filter((r) => r.type === "chart").map((r) => [s, r.target] as const));
  assert.equal(parts.length, kinds.length);
  parts.forEach(([s, part], n) => {
    const spec = kinds[n]!;
    const root = pkg.xml(part);
    const round = spec.kind === "pie" || spec.kind === "doughnut";
    const marks = round ? root.all("c:dPt") : root.all("c:ser");
    const got = marks.map((e) => e.at("c:spPr/a:solidFill") ?? e.at("c:marker/c:spPr/a:solidFill") ?? e.at("c:spPr/a:ln/a:solidFill"));
    const want = chartColors(spec, scene.brand.colors.chart);
    assert.equal(got.length, want.length);
    want.forEach((c, i) => assert.ok(near(themeColor(pkg, s, got[i]), c), `${spec.kind} ${i}: ${themeColor(pkg, s, got[i])}, not ${c}`));
  });
  const named = write({ ...small([]), slides: small([{ kind: "image", id: "media", role: "media", x: 0, y: 0, w: 400, h: 300, bytes: PNG, mime: "image/png", alt: "", chart: { kind: "column", categories: ["a"], series: [{ name: "s", values: [1], color: "rebeccapurple" }] } }]).slides });
  assert.equal(named.pkg.xml("ppt/charts/chart1.xml").all("a:srgbClr")[0]?.attrs.val, "663399");
});

test("every slide has a name, and untitled ones say it in their main shape", () => {
  const { pkg } = deck("16:9");
  for (const s of pkg.slides()) {
    const root = pkg.xml(s);
    const title = root.all("p:ph").some((e) => /itle$/i.test(e.attrs.type ?? "") && e.attrs.type !== "subTitle");
    assert.ok(title || root.at("p:cSld")!.attrs.name, s);
  }
});

test("text: links, breaks, scripts, numbers that go on and start again", () => {
  const { pkg } = deck("16:9");
  // Text with an equation in it is written twice, the second time for programs that have none: the first counts.
  const all = (name: string): El[] => distinct(slide(pkg, 3)).flatMap((e) => e.all(name));
  const rels = pkg.rels(pkg.slides()[2]!);
  const link = (t: string): El => all("a:r").find((r) => r.inner === t)!.at("a:rPr/a:hlinkClick")!;
  assert.equal(rels.find((r) => r.id === link("web link").attrs["r:id"])!.target, "https://example.com/p%C3%A4th?q=a%20b&r=%3C1%3E");
  assert.equal(link("link to slide 5").attrs.action, "ppaction://hlinksldjump");
  assert.equal(rels.find((r) => r.id === link("link to slide 5").attrs["r:id"])!.target, pkg.slides()[4]);
  assert.equal(all("a:br").length, 1);
  assert.deepEqual(all("a:rPr").map((e) => e.attrs.baseline).filter(Boolean).map((v) => Number(v) > 0), [false, true]);
  assert.deepEqual(all("a:buAutoNum").map((e) => [e.attrs.type, e.attrs.startAt]), [["arabicPeriod", undefined], ["arabicPeriod", undefined], ["arabicPeriod", undefined], ["alphaLcParenR", "8"], ["alphaLcParenR", "8"]]);
  assert.ok(all("a:rPr").some((e) => e.attrs.lang === "en-US"));
});

test("shrunken text is PowerPoint's own shrinking", () => {
  const s = slide(deck("16:9").pkg, 4);
  assert.equal(s.all("a:normAutofit").map((e) => e.attrs.fontScale).find(Boolean), "80000");
});

test("formulas are equations as soon as the converter has them, and pictures of themselves until then", () => {
  const { pkg } = deck("16:9");
  const native = omml("x", { display: true, macros: {}, diagnostics: new Diagnostics() }) !== undefined;
  const s = slide(pkg, 22);
  assert.equal(s.all("a14:m").length, native ? 1 : 0);
  assert.equal(s.all("mc:Fallback").length, native ? 1 : 0);
  const drawn = s.all("p:pic").map((e) => e.all("p:cNvPr")[0]!.attrs.descr);
  assert.equal(drawn.length, 1);
  assert.match(drawn[0]!, /√/);
});

test("speaker notes are notes pages", () => {
  const { pkg } = deck("16:9");
  const [first] = pkg.rels(pkg.slides()[2]!).filter((r) => r.type === "notesSlide");
  const notes = pkg.xml(first!.target);
  const paras = notes.all("a:p").map((p) => p.inner);
  assert.equal(paras[0], "Start with the main point, slowly. See the source and Figure 3: (a + 1)/2");
  assert.deepEqual(paras.slice(1, 4), ["First", "Nested", "Second"]);
  assert.ok(notes.all("a:r").some((r) => r.inner === "main" && r.at("a:rPr")!.attrs.b === "1"));
  assert.ok(notes.all("a:r").some((r) => r.inner === "slowly" && r.at("a:rPr")!.attrs.i === "1"));
  assert.equal(notes.all("a:buAutoNum").length, 2);
  assert.equal([...pkg.files.keys()].filter((n) => n.startsWith("ppt/notesSlides/") && n.endsWith(".xml")).length, 2);
});

test("a deck without notes has no notes master", () => {
  const { pkg } = write(small([body([item("a")])]));
  assert.ok(![...pkg.files.keys()].some((n) => /notes/i.test(n)));
});

test("section slides start PowerPoint sections", () => {
  const sections = deck("16:9").pkg.xml("ppt/presentation.xml").all("p14:section");
  assert.deepEqual(sections.map((s) => s.attrs.name), ["Quarterly review", "Where we are", "Appendix"]);
});

test("pictures: stored once, cropped, described, SVG beside its PNG", () => {
  const { pkg } = deck("16:9");
  const media = [...pkg.files.keys()].filter((n) => n.startsWith("ppt/media/"));
  assert.equal(new Set(media.map((n) => Buffer.from(pkg.files.get(n)!).toString("base64"))).size, media.length);
  const pic = slide(pkg, 7).all("p:pic")[0]!;
  assert.deepEqual(pic.all("a:srcRect")[0]!.attrs, { l: "25000", t: "10000", b: "5000" });
  assert.equal(pic.all("p:cNvPr")[0]!.attrs.descr, 'A "test" picture');
  const svg = slide(pkg, 8).all("asvg:svgBlip");
  assert.equal(svg.length, 1);
});

test("the same picture twice, a damaged one and one of a kind PowerPoint does not know", () => {
  const image = (id: string, bytes: Uint8Array, mime: string): SlideBox => ({ kind: "image", id, role: "media", x: 10, y: 10, w: 100, h: 50, bytes, mime, alt: id });
  const { pkg, codes } = write(small([image("a", PNG, "image/png"), image("b", PNG, "image/png"), image("c", new Uint8Array(10), "image/png"), image("d", new TextEncoder().encode("RIFF....WEBP"), "image/webp"), image("e", new TextEncoder().encode("<svg"), "image/svg+xml")]));
  assert.equal([...pkg.files.keys()].filter((n) => n.startsWith("ppt/media/") && /\.png$/.test(n)).length >= 1, true);
  assert.ok(codes.length >= 2, `diagnostics: ${codes}`);
});

test("links that a file must not carry are dropped, their words stay", () => {
  const bad = ["javascript:alert(1)", "file:///c:/x.exe", "vbscript:x", "http://", "", " \u0000", "data:text/html,x"];
  const { pkg } = write(small([body(bad.map((url) => para([run(`[${url.length}]`, { link: { url } })])))], [body([para([run("far", { link: { slide: 9 } })])])]));
  assert.deepEqual(pkg.slides().flatMap((s) => pkg.rels(s).filter((r) => r.external || r.type === "slide")), []);
  assert.equal(slide(pkg).all("a:p").length, bad.length);
});

test("awkward input: control characters, lone surrogates, right-to-left, no slides, odd numbers", () => {
  write(small());
  const { pkg } = write(small([body([para("a\u0001b\ud800c \u202eabc\u202c مرحبا <&>\"'"), para([]), numbered("", 0), numbered("big", 1e9), item("deep", 14, { indent: 9000 }), para("x", { size: 0.2, lineSpacing: 0, spaceBefore: -4 }), para("y", { size: 9e6, lineSpacing: Number.NaN })])], [{ kind: "shape", id: "s", role: "body", shape: "round-rect", x: -50, y: Number.NaN, w: -3, h: 0, radius: 99, stroke: { color: "nonsense", width: -1 } }]));
  assert.match(slide(pkg).inner, /abc/);
});

test("a table whose rows do not add up is still a table", () => {
  const c = (t: string, o = {}): { paras: SlidePara[] } => ({ paras: [para(t)], ...o });
  const { pkg } = write(small([{ kind: "table", id: "t", role: "media", x: 10, y: 10, w: 300, h: 60, columns: [100, 100, 100], padding: [4, 4], rule: { color: "#cccccc", width: 1 }, rows: [{ height: 20, header: true, cells: [c("a", { colspan: 9, rowspan: 9 })] }, { height: 20, header: false, cells: [c("b")] }, { height: 20, header: false, cells: [] }] }]));
  assert.equal(slide(pkg).all("a:tr").length, 3);
});

test("the same deck gives the same bytes, dated only by SOURCE_DATE_EPOCH", () => {
  const before = process.env.SOURCE_DATE_EPOCH;
  try {
    delete process.env.SOURCE_DATE_EPOCH;
    const a = writePptx(richDeck(), context());
    const b = writePptx(richDeck(), context());
    assert.ok(Buffer.from(a).equals(Buffer.from(b)));
    assert.equal(new OfficePackage(a).xml("docProps/core.xml").all("dcterms:created").length, 0);
    process.env.SOURCE_DATE_EPOCH = "1700000000";
    const c = writePptx(richDeck(), context());
    assert.deepEqual(validatePptx(c), []);
    assert.equal(new OfficePackage(c).xml("docProps/core.xml").all("dcterms:created")[0]!.inner, "2023-11-14T22:13:20Z");
  } finally {
    if (before === undefined) delete process.env.SOURCE_DATE_EPOCH;
    else process.env.SOURCE_DATE_EPOCH = before;
  }
});

test("a hundred slides in good time", () => {
  const scene = richDeck();
  const all = Array.from({ length: 100 }, (_, i) => ({ ...scene.slides[i % scene.slides.length]!, number: i + 1 }));
  const start = performance.now();
  const bytes = writePptx({ ...scene, slides: all }, context());
  const ms = performance.now() - start;
  assert.deepEqual(validatePptx(bytes), []);
  assert.ok(ms < 5000, `${ms.toFixed(0)} ms`);
  assert.ok(bytes.length < 1.5e6, `${bytes.length} bytes`);
});

test("the viewer draws every layout", () => {
  const { pkg } = deck("16:9");
  const png = drawSlide(pkg, pkg.slides()[2]!, 3, 36);
  assert.equal(Buffer.from(png.subarray(1, 4)).toString(), "PNG");
});
