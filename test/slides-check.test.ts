/**
 * The checks on a deck, against scenes built to fail: each check must report the fault with its
 * slide, its size and a way out, and must stay quiet on a scene that is right.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DEFAULT_BRAND } from "../src/brand.js";
import { type Diagnostic, Diagnostics } from "../src/diagnostics.js";
import { checkDeck } from "../src/slides/index.js";
import type { DeckScene, ImageBox, MathBox, SlideBox, SlidePara, SlideScene, TableBox, TableCellBox, TextBox } from "../src/slides/types.js";
import { fontless } from "./slides-kit.js";

const brand = fontless(DEFAULT_BRAND);

const para = (text: string, o: Partial<SlidePara> = {}): SlidePara => ({ runs: [{ text }], level: 0, size: 20, indent: 0, hanging: 0, align: "left", lineSpacing: 1.2, spaceBefore: 0, spaceAfter: 0, ...o });
const box = (text: string | SlidePara[], o: Partial<TextBox> = {}): TextBox => ({ kind: "text", id: o.role ?? "body", role: "body", x: 48, y: 112, w: 864, h: 300, paras: typeof text === "string" ? [para(text)] : text, insets: [0, 0, 0, 0], valign: "top", font: "body", color: "#1d232a", ...o });
const cell = (text: string, o: Partial<TableCellBox> = {}): TableCellBox => ({ paras: [para(text, { size: 16 })], ...o });
const table = (rows: TableCellBox[][], o: Partial<TableBox> = {}): TableBox => ({ kind: "table", id: "media", role: "media", x: 48, y: 112, w: 400, h: 32 * rows.length, columns: [200, 200], rows: rows.map((cells) => ({ height: 32, header: false, cells })), padding: [4, 8], rule: { color: "#c9d1d9", width: 1 }, ...o });
const image = (o: Partial<ImageBox> = {}): ImageBox => ({ kind: "image", id: "media", role: "media", x: 100, y: 120, w: 200, h: 100, bytes: new Uint8Array(), mime: "image/png", alt: "", ...o });

function check(boxes: SlideBox[], o: Partial<SlideScene> = {}): Diagnostic[] {
  const scene: DeckScene = { width: 960, height: 540, brand, macros: {}, slides: [{ number: 3, layout: "content", title: "Costs", background: "#ffffff", boxes, anchors: [], pos: { line: 7, col: 1 }, ...o }] };
  const d = new Diagnostics();
  checkDeck(scene, d);
  return d.sorted();
}
const codes = (list: readonly Diagnostic[]): string[] => list.map((d) => d.code);

describe("slide checks: a scene that is right", () => {
  it("reports nothing", () => {
    const title = box([para("Costs", { size: 32 })], { role: "title", y: 34, h: 66, font: "heading", color: "#1f3a5f" });
    const list = check([title, box("Fuel is a third of the budget."), image({ x: 500, y: 420, h: 60 }), box([para("7", { size: 11 })], { role: "slide-number", y: 504, h: 18 })]);
    assert.deepEqual(list, []);
  });
});

describe("SLD001: what does not fit", () => {
  it("gives the points a text runs past its box, the slide and the source line", () => {
    // Ten lines of 24 points in a box of 100: 140 too many.
    const [d, ...more] = check([box(Array.from({ length: 10 }, (_, k) => para(`Point ${k + 1}`)), { h: 100 })]);
    assert.equal(more.length, 0);
    assert.equal(d!.code, "SLD001");
    assert.equal(d!.severity, "warning");
    assert.match(d!.message, /^Slide 3 "Costs": The body text is 140 pt too tall for its place/);
    assert.equal(d!.line, 7);
    assert.match(d!.hint!, /split the slide/i);
  });

  it("says when the overflow also leaves the slide, and on which side", () => {
    const list = check([box(Array.from({ length: 30 }, () => para("Line")), { h: 380 })]);
    assert.ok(list.some((d) => d.code === "SLD001" && /292 pt off the bottom of the slide/.test(d.message)), JSON.stringify(list));
  });

  it("does not believe a scene that claims its text fits", () => {
    assert.ok(codes(check([box(Array.from({ length: 10 }, () => para("Line")), { h: 100, contentHeight: 90 })])).includes("SLD001"));
  });

  it("names a word that has to be broken where no break belongs", () => {
    const [d] = check([box("Methionylthreonylthreonylglutaminylarginyltyrosyl", { w: 200 })]);
    assert.equal(d!.code, "SLD001");
    assert.match(d!.message, /has a word \d+ pt too long for its place; "Methionylthreonyl.*is broken across lines/);
  });

  for (const [side, at] of [["left", { x: -30 }], ["right", { x: 900 }], ["top", { y: -12 }], ["bottom", { y: 500 }]] as const) {
    it(`finds a picture off the ${side}`, () => {
      const [d, ...more] = check([image(at)]);
      assert.equal(more.length, 0);
      assert.equal(d!.code, "SLD001");
      assert.match(d!.message, new RegExp(`runs \\d+ pt off the ${side} of the slide`));
    });
  }

  it("finds a table cell taller than its row, and says which", () => {
    const [d] = check([table([[cell("a"), cell("b")], [cell("c"), cell("a note that needs far more than one line of this narrow column to be told")]])]);
    assert.equal(d!.code, "SLD001");
    assert.match(d!.message, /row 2, column 2/);
  });

  it("finds a formula wider than its box", () => {
    const m: MathBox = { kind: "math", id: "body", role: "body", x: 48, y: 120, w: 120, h: 60, tex: "a+b+c+d+e+f+g+h+i+j+k+l+m+n+o+p", size: 22, color: "#1d232a" };
    assert.match(check([m])[0]!.message, /formula is \d+ pt too wide/);
    assert.deepEqual(check([{ ...m, w: 700 }]), []);
  });

  it("reports a box without a place instead of failing", () => {
    assert.match(check([box("x", { x: Number.NaN })])[0]!.message, /no usable place/);
  });
});

describe("SLD002: boxes that collide", () => {
  it("names both boxes and the size of the overlap", () => {
    const [d, ...more] = check([box("Left", { w: 400, h: 200 }), image({ x: 428, y: 212, w: 200, h: 200 })]);
    assert.equal(more.length, 0);
    assert.equal(d!.code, "SLD002");
    assert.match(d!.message, /the body text and the picture \(media\) overlap by 20 pt by 100 pt|the body text and the picture.* overlap by 20 pt by 100 pt/);
    assert.match(d!.hint!, /sideways/);
  });

  it("lets boxes touch, and decoration lie under anything", () => {
    assert.deepEqual(check([box("Left", { w: 400, h: 200 }), image({ x: 448, y: 112 })]), []);
    assert.deepEqual(check([{ kind: "shape", id: "decoration", role: "decoration", shape: "rect", x: 40, y: 100, w: 500, h: 200, fill: "#f1f4f7", overlapOk: true }, box("On a panel", { w: 400, h: 100 })]), []);
  });

  it("finds every pair, whatever order the boxes come in", () => {
    const at = (x: number, y: number, id: string) => image({ x, y, w: 100, h: 100, id });
    assert.equal(check([at(100, 100, "a"), at(150, 150, "b"), at(180, 120, "c")]).filter((d) => d.code === "SLD002").length, 3);
  });
});

describe("SLD003: text too small", () => {
  it("quotes the text and both sizes", () => {
    const [d, ...more] = check([box([para("Fine print", { size: 9 })])]);
    assert.equal(more.length, 0);
    assert.equal(d!.code, "SLD003");
    assert.match(d!.message, /9 pt \("Fine print"\), under the readable minimum of 14 pt/);
  });

  it("looks into runs and table cells, and leaves raised marks and the footer alone", () => {
    assert.deepEqual(codes(check([box([{ ...para("ok"), runs: [{ text: "ok " }, { text: "small", size: 10 }] }])])), ["SLD003"]);
    assert.deepEqual(codes(check([table([[cell("a"), { paras: [para("b", { size: 8 })] }]])])), ["SLD003"]);
    assert.deepEqual(check([box([{ ...para("x"), runs: [{ text: "x" }, { text: "2", size: 12, script: "super" }] }]), box([para("Northwind", { size: 11 })], { role: "footer", y: 504, h: 18 })]), []);
  });
});

describe("SLD006: too much on a slide", () => {
  it("counts lines and words", () => {
    const [d, ...more] = check([box(Array.from({ length: 16 }, (_, k) => para(`Point ${k}`, { size: 14 })), { h: 380 })]);
    assert.equal(more.length, 0);
    assert.equal(d!.code, "SLD006");
    assert.equal(d!.severity, "info");
    assert.match(d!.message, /16 lines and 32 words/);
  });
});

describe("A11Y002: contrast against what is really behind the text", () => {
  const pale = (o: Partial<TextBox> = {}) => box("Hard to read", { color: "#8a94a0", ...o });

  it("uses the slide's background", () => {
    const [d, ...more] = check([pale({ paras: [para("Hard to read", { size: 16 })] })]);
    assert.equal(more.length, 0);
    assert.equal(d!.code, "A11Y002");
    assert.match(d!.message, /#8a94a0 on #ffffff \("Hard to read"\), a contrast of 3\.\d:1 where 4\.5:1 is needed/);
    assert.match(d!.hint!, /darker/);
  });

  it("asks less of large text", () => {
    assert.deepEqual(check([pale()]), []); // 20 pt counts as large: 3:1 is enough
    assert.deepEqual(codes(check([box("Fainter", { color: "#b9c0c8" })])), ["A11Y002"]);
  });

  it("sees the shape under the text, not the slide behind the shape", () => {
    const shape = (fill: string): SlideBox => ({ kind: "shape", id: "decoration", role: "decoration", shape: "rect", x: 40, y: 100, w: 880, h: 330, fill, overlapOk: true });
    assert.deepEqual(codes(check([shape("#1f3a5f"), box("Dark on dark")])), ["A11Y002"]);
    assert.deepEqual(check([shape("#1f3a5f"), box("White on dark", { color: "#ffffff" })]), []);
    // Drawn later, the shape hides the text rather than backing it; the text still stands on the slide.
    assert.deepEqual(codes(check([box("White on white", { color: "#ffffff" }), shape("#1f3a5f")])), ["A11Y002"]);
  });

  it("uses the box's own fill, a cell's fill and a highlight", () => {
    assert.deepEqual(codes(check([box("x", { fill: "#1d232a" })])), ["A11Y002"]);
    assert.deepEqual(codes(check([table([[cell("a", { fill: "#1f3a5f" }), cell("b")]])])), ["A11Y002"]);
    assert.deepEqual(codes(check([box([{ ...para(""), runs: [{ text: "marked", highlight: "#222222" }] }])])), ["A11Y002"]);
  });

  it("does not guess over a picture", () => {
    assert.deepEqual(codes(check([image({ x: 0, y: 0, w: 960, h: 540, overlapOk: true }), box("White", { color: "#ffffff" })])), []);
  });
});

describe("slide checks: hostile scenes", () => {
  it("stay bounded in reports and time", () => {
    const boxes = Array.from({ length: 1500 }, (_, k) => box([para("tiny", { size: 5 })], { id: `b${k}`, x: 50 + (k % 7), y: 50 + (k % 11) }));
    const t = performance.now();
    const list = check(boxes);
    assert.ok(list.length < 40, `${list.length} reports`);
    assert.ok(performance.now() - t < 8000);
  });
});
