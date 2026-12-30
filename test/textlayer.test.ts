/**
 * The PDF text layer: spaces between words. Words are positioned one by one,
 * so the writer puts a space character (the font's blank space glyph,
 * stretched over the gap with Tc, mapped to U+0020) wherever interword glue
 * or a wide gap separates text on a baseline. Extractors that only read the
 * characters shown (no gap heuristics: pdf.js 1.x in pdf-parse, many invoice
 * scanners) must read "Carrier: Lone Star Overnight", and nothing drawn may move.
 */

import assert from "node:assert/strict";
import { inflateSync } from "node:zlib";
import { describe, test } from "node:test";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { bundledFont } from "../src/font/index.js";
import { convert } from "../src/index.js";
import { type Glyphs, shapeText } from "../src/layout/index.js";
import { createPdfWriter } from "../src/pdf/writer.js";
import { pdfText } from "./pdftext.js";

// ===========================================================================
// A small extractor: the characters each show operator draws, through the
// fonts' ToUnicode CMaps, in content order. A line ends where the baseline
// changes; nothing is inferred from gaps.

function pdfObjects(bytes: Uint8Array): Map<number, { body: string; data?: string }> {
  const s = pdfText(bytes);
  const out = new Map<number, { body: string; data?: string }>();
  const re = /(\d+) 0 obj\s*([\s\S]*?)endobj/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) {
    const text = m[2];
    const at = text.search(/stream\r?\n/);
    if (at < 0) {
      out.set(Number(m[1]), { body: text });
      continue;
    }
    const body = text.slice(0, at);
    const start = at + text.slice(at).indexOf("\n") + 1;
    const raw = Buffer.from(text.slice(start, text.lastIndexOf("endstream")).replace(/\r?\n$/, ""), "latin1");
    let data = raw.toString("latin1");
    if (/FlateDecode/.test(body)) {
      try {
        data = inflateSync(raw).toString("latin1");
      } catch {
        // not text
      }
    }
    out.set(Number(m[1]), { body, data });
  }
  return out;
}

function parseCMap(cmap: string): Map<number, string> {
  const map = new Map<number, string>();
  const utf16 = (hex: string) => {
    const units: number[] = [];
    for (let i = 0; i < hex.length; i += 4) units.push(parseInt(hex.slice(i, i + 4), 16));
    return String.fromCharCode(...units);
  };
  for (const block of cmap.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const e of block[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) map.set(parseInt(e[1], 16), utf16(e[2]));
  }
  for (const block of cmap.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const e of block[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) {
      const lo = parseInt(e[1], 16);
      const hi = parseInt(e[2], 16);
      const u = parseInt(e[3], 16);
      for (let c = lo; c <= hi; c++) map.set(c, String.fromCharCode(u + c - lo));
    }
  }
  return map;
}

/** The text of every page, in order; lines separated by "\n", pages by "\f". */
function extract(bytes: Uint8Array): string {
  const objs = pdfObjects(bytes);
  const get = (ref: string | undefined) => (ref ? objs.get(Number(ref)) : undefined);
  // Resource name -> ToUnicode map, from every /Font dictionary.
  const fonts = new Map<string, Map<number, string>>();
  for (const o of objs.values()) {
    for (const block of o.body.matchAll(/\/Font\s*<<([^>]*)>>/g)) {
      for (const [, name, ref] of block[1].matchAll(/\/(\S+?)\s+(\d+) 0 R/g)) {
        const tu = /\/ToUnicode (\d+) 0 R/.exec(get(ref)?.body ?? "")?.[1];
        const data = get(tu)?.data;
        if (data) fonts.set(name, parseCMap(data));
      }
    }
  }
  const root = [...objs.values()].find((o) => /\/Type\s*\/Pages/.test(o.body))!;
  const kids = [.../\/Kids\s*\[([^\]]*)\]/.exec(root.body)![1].matchAll(/(\d+) 0 R/g)].map((k) => k[1]);
  const pages: string[] = [];
  for (const kid of kids) {
    const contents = /\/Contents (\d+) 0 R/.exec(get(kid)!.body)?.[1];
    pages.push(showText(get(contents)?.data ?? "", fonts));
  }
  return pages.join("\f");
}

function showText(content: string, fonts: Map<string, Map<number, string>>): string {
  const tokens = content.match(/<[0-9A-Fa-f]*>|\[|\]|\/[^\s/<>[\]()]+|[-+]?\d*\.?\d+|[A-Za-z*'"]+/g) ?? [];
  let out = "";
  let font: Map<number, string> | undefined;
  let ty = 0;
  let lastY: number | undefined;
  const stack: string[] = [];
  const show = (hex: string) => {
    if (lastY !== undefined && Math.abs(ty - lastY) > 0.01) out += "\n";
    lastY = ty;
    for (let i = 0; i + 4 <= hex.length; i += 4) out += font?.get(parseInt(hex.slice(i, i + 4), 16)) ?? "\ufffd";
  };
  for (const t of tokens) {
    if (t === "BT") ty = 0;
    else if (t === "Td") {
      ty += Number(stack[stack.length - 1]);
      stack.length = 0;
    } else if (t === "Tf") {
      font = fonts.get(stack[stack.length - 2].slice(1));
      stack.length = 0;
    } else if (t === "Tj") {
      show(stack[stack.length - 1].slice(1, -1));
      stack.length = 0;
    } else if (t === "TJ") {
      for (const s of stack) if (s.startsWith("<")) show(s.slice(1, -1));
      stack.length = 0;
    } else if (/^[A-Za-z*'"]+$/.test(t)) stack.length = 0;
    else if (t !== "[" && t !== "]") stack.push(t);
  }
  return out;
}

async function pdfjsText(bytes: Uint8Array): Promise<string> {
  const doc = await pdfjs.getDocument({ data: bytes.slice(), verbosity: 0, isOffscreenCanvasSupported: false, useSystemFonts: false }).promise;
  let out = "";
  for (let n = 1; n <= doc.numPages; n++) {
    for (const it of (await (await doc.getPage(n)).getTextContent()).items) if ("str" in it) out += it.str + (it.hasEOL ? "\n" : "");
  }
  await doc.destroy();
  return out;
}

async function render(source: string, from: "markdown" | "latex" = "markdown"): Promise<Uint8Array> {
  const res = await convert({ source, from, to: "pdf" });
  assert.ok(res.data instanceof Uint8Array, "a PDF");
  return res.data as Uint8Array;
}

const lines = (t: string) => t.split(/[\n\f]/);

// ===========================================================================

describe("text layer: spaces between words", () => {
  test("interword glue and fixed spaces are marked as spaces", () => {
    const list = shapeText("Lone Star Overnight", { fonts: [bundledFont("LMRoman")], size: 10 });
    const glue = list.filter((n) => n.t === "glue");
    assert.equal(glue.length, 2);
    for (const g of glue) assert.equal(g.t === "glue" && g.space, true);
  });

  test("a label and its value read back with their spaces", async () => {
    const bytes = await render("**Carrier:** Lone Star Overnight\n**Tracking:** LSO 99812 3341\n");
    const text = extract(bytes);
    assert.ok(text.includes("Carrier: Lone Star Overnight"), text);
    assert.ok(text.includes("Tracking: LSO 99812 3341"), text);
    // No doubled spaces, and none at a line's end but where the paragraph goes on.
    assert.ok(!/ {2}/.test(text), text);
    for (const l of lines(text)) assert.ok(!/ $/.test(l) || l === "Carrier: Lone Star Overnight ", JSON.stringify(l));
    const viaPdfjs = await pdfjsText(bytes);
    assert.ok(viaPdfjs.includes("Carrier: Lone Star Overnight"), viaPdfjs);
  });

  test("table cells keep the words inside them apart, and neighbouring cells apart", async () => {
    const md = [
      "| Item | Description | Qty | Unit price | Amount |",
      "|:-----|:------------|----:|-----------:|-------:|",
      "| WID-100 | Widget assembly, left hand | 2 | $12.50 | $25.00 |",
      "| SVC-9 | On site installation | 1 | $180.00 | $180.00 |",
      "",
    ].join("\n");
    const text = extract(await render(md));
    assert.ok(lines(text).includes("Item Description Qty Unit price Amount"), text);
    assert.ok(lines(text).includes("WID-100 Widget assembly, left hand 2 $12.50 $25.00"), text);
    assert.ok(lines(text).includes("SVC-9 On site installation 1 $180.00 $180.00"), text);
  });

  test("justified lines with many words: every word apart, hyphenated line ends without a stray space", async () => {
    const words =
      "Justified text with many words keeps every word apart while incomprehensibilities, internationalization and counterrevolutionaries stretch the line breaker, so that hyphenation happens at the ends of several lines in this deliberately long paragraph about nothing in particular, and the interword glue of every line is stretched or shrunk by a different amount.";
    const md = `---\ngeometry: margin=2.6in\n---\n\n${words}\n`;
    const text = extract(await render(md));
    const body = lines(text).filter((l) => l.trim() && !/^\d+$/.test(l.trim()));
    assert.ok(body.length >= 6, text);
    assert.ok(body.some((l) => /\p{L}-$/u.test(l)), `some line ends in a hyphen:\n${text}`);
    for (const l of body) {
      assert.ok(!/ {2}/.test(l) && !/^ /.test(l), JSON.stringify(l));
      assert.ok(!/ -$/.test(l), `no space before the hyphen: ${JSON.stringify(l)}`);
    }
    // Joined again (a hyphen at a line end joins the halves), the paragraph reads back word for word.
    const joined = body.map((l, i) => (i < body.length - 1 && /\p{L}-$/u.test(l) ? l.slice(0, -1) : l)).join("");
    assert.equal(joined, words, "a line broken between words stores the space, for readers that follow the tags alone");
    // Without tags the lines end at their last letter.
    const plain = lines(extract(await render(md.replace("---\n", "---\ntagged: false\n"))));
    assert.deepEqual(plain.filter((l) => / $/.test(l)), []);
  });

  test("a line with many short words", async () => {
    const words = "a b c d e f g h i j k l m n o p q r s t u v w x y z";
    const text = extract(await render(`${words}\n`));
    assert.ok(lines(text).includes(words), text);
  });

  test("math is not split by spaces, and the words around it are spaced", async () => {
    const text = extract(await render("Inline math $f(x)=\\sin x+\\alpha_1$ sits in a sentence.\n"));
    assert.ok(text.includes("Inline math f(x)=sin"), text);
    assert.ok(/sits in a sentence\./.test(text), text);
    assert.ok(!/f \(|\( x|x \)/.test(text), text);
  });

  test("no spaces are invented between CJK characters", async () => {
    const res = await convert({ source: "中文文本不应在字符之间插入空格。日本語のテキスト。\n", to: "pdf" });
    if (res.diagnostics.some((d) => /font/i.test(d.message))) return; // no CJK font on this machine
    const text = extract(res.data as Uint8Array);
    assert.ok(text.includes("中文文本不应在字符之间插入空格。日本語のテキスト。"), text);
  });

  test("LaTeX input and a code block", async () => {
    const tex = "\\documentclass{article}\n\\begin{document}\nThe quick brown fox, \\textbf{bold words} and \\emph{emphasis}.\n\\end{document}\n";
    assert.ok(extract(await render(tex, "latex")).includes("The quick brown fox, bold words and emphasis."));
    const code = extract(await render("```\nlet total = price * qty;\n```\n"));
    assert.ok(code.includes("let total = price * qty;"), code);
  });
});

// ===========================================================================

describe("text layer: the writer", () => {
  /** Two words drawn as separate runs with a gap of `gap` points, flagged or not. */
  function twoWords(fontName: "Main" | "LMRoman", gap: number, flag: boolean, hscale?: number): string {
    const font = bundledFont(fontName);
    const w = createPdfWriter({ compress: false });
    const page = w.addPage(300, 100);
    const a = shapeText("Lone", { fonts: [font], size: 10 })[0] as Glyphs;
    const b = shapeText("Star", { fonts: [font], size: 10 })[0] as Glyphs;
    page.glyphs(font, 10, 20, 50, a.gids, a.advances, a.text, undefined, undefined, undefined, hscale);
    page.glyphs(font, 10, 20 + a.width + gap, 50, b.gids, b.advances, b.text, undefined, undefined, undefined, hscale, flag);
    return Buffer.from(w.finish()).toString("latin1");
  }

  /** Where each show operator after BT starts: the sum of the Td offsets before it, ignoring the space glyph's own. */
  function wordStarts(pdf: string, spaceHex: string | undefined): number[] {
    const content = /BT[\s\S]*?ET/.exec(pdf)![0];
    const out: number[] = [];
    let x = 0;
    for (const m of content.matchAll(/([-\d.]+) [-\d.]+ Td|(<[0-9A-F]+>) Tj|\[(.*?)\] TJ/g)) {
      if (m[1] !== undefined) x = Math.round((x + Number(m[1])) * 1e4) / 1e4;
      else if (m[2] !== `<${spaceHex}>`) out.push(x);
    }
    return out;
  }

  /** The code ToUnicode maps to U+0020, as four hex digits. */
  function spaceCode(pdf: string): string | undefined {
    for (const o of pdfObjects(Buffer.from(pdf, "latin1")).values()) {
      if (!o.data?.includes("begincmap")) continue;
      for (const [code, text] of parseCMap(o.data)) if (text === " ") return code.toString(16).toUpperCase().padStart(4, "0");
    }
    return undefined;
  }

  /** The codes /W gives a width for. */
  function widthCodes(pdf: string): Set<number> {
    const w = /\/W \[(.*?)\]\s*(?:\/|>>)/.exec(pdf)![1];
    const out = new Set<number>();
    const tokens = w.match(/\[[^\]]*\]|[-\d.]+/g)!;
    for (let i = 0; i < tokens.length; ) {
      const first = Number(tokens[i]);
      if (tokens[i + 1].startsWith("[")) {
        const n = tokens[i + 1].slice(1, -1).trim().split(/\s+/).length;
        for (let k = 0; k < n; k++) out.add(first + k);
        i += 2;
      } else {
        for (let c = first; c <= Number(tokens[i + 1]); c++) out.add(c);
        i += 3;
      }
    }
    return out;
  }

  for (const fontName of ["Main", "LMRoman"] as const) {
    test(`a flagged gap gets a space glyph mapped to U+0020, and the word stays put (${fontName === "Main" ? "TrueType" : "CFF"})`, () => {
      const plain = twoWords(fontName, 2.5, false);
      const spaced = twoWords(fontName, 2.5, true);
      // ToUnicode maps the space glyph's code to U+0020, the content shows it, and /W has its width (the subset keeps it).
      const space = spaceCode(spaced);
      assert.ok(space, spaced);
      assert.ok(spaced.includes(`<${space}> Tj`), spaced);
      assert.ok(widthCodes(spaced).has(parseInt(space!, 16)), "width of the space glyph");
      assert.equal(spaceCode(plain), undefined);
      assert.deepEqual(wordStarts(spaced, space), wordStarts(plain, undefined));
      assert.equal(extract(Buffer.from(spaced, "latin1")), "Lone Star");
      assert.equal(extract(Buffer.from(plain, "latin1")), "LoneStar");
    });
  }

  test("expanded glyphs (Tz) and a shrunk gap narrower than the space glyph", () => {
    const plain = twoWords("LMRoman", 1.2, false, 1.02);
    const spaced = twoWords("LMRoman", 1.2, true, 1.02);
    assert.ok(/-[\d.]+ Tc/.test(spaced), "negative character spacing narrows the space glyph");
    assert.deepEqual(wordStarts(spaced, spaceCode(spaced)), wordStarts(plain, undefined));
    assert.equal(extract(Buffer.from(spaced, "latin1")), "Lone Star");
  });

  test("a wide gap on the same baseline gets a space without a flag; a narrow one does not", () => {
    assert.equal(extract(Buffer.from(twoWords("Main", 12, false), "latin1")), "Lone Star");
    assert.equal(extract(Buffer.from(twoWords("Main", 1, false), "latin1")), "LoneStar");
  });

  test("no space across baselines", () => {
    const font = bundledFont("Main");
    const w = createPdfWriter({ compress: false });
    const page = w.addPage(300, 100);
    const a = shapeText("Lone", { fonts: [font], size: 10 })[0] as Glyphs;
    page.glyphs(font, 10, 20, 50, a.gids, a.advances, a.text);
    page.glyphs(font, 10, 20, 30, a.gids, a.advances, a.text, undefined, undefined, undefined, undefined, true);
    const pdf = Buffer.from(w.finish()).toString("latin1");
    assert.equal(extract(Buffer.from(pdf, "latin1")), "Lone\nLone");
  });
});
