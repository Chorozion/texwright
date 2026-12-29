/**
 * Draws the slides of a .pptx from its own XML, never from the scene: placeholders take what they
 * inherit from layout and master, theme colours go through the colour map, text is broken into
 * lines with the installed typefaces. A stand-in for PowerPoint, to see wrong places, colours and
 * missing text with; its line breaks and spacing are close, not PowerPoint's.
 *
 * `slideShapes` gives the same reading as data, for comparing a slide with its scene.
 *
 *   node dist/test/pptx-view.js deck.pptx folder [slide ...]
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { type Font, bundledFont, fallbackFor, findSystemFont } from "../src/font/index.js";
import type { Color, PathCommand } from "../src/layout/types.js";
import type { PdfPage } from "../src/pdf/api.js";
import { createRasterWriter } from "../src/raster/index.js";
import { type El, OfficePackage } from "./pptx-read.js";

const EMU = 12700;

export interface ShownRun {
  text: string;
  size: number;
  color: string;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  face: string;
  highlight?: string;
  baseline: number;
  link?: string;
  break?: boolean;
}

export interface ShownPara {
  runs: ShownRun[];
  level: number;
  align: string;
  left: number;
  first: number;
  before: number;
  after: number;
  /** Fraction of the typeface's own line. */
  lines: number;
  bullet?: { text: string; color: string };
}

export interface Shown {
  kind: "text" | "picture" | "table" | "chart" | "line" | "shape";
  name: string;
  placeholder?: string;
  x: number;
  y: number;
  w: number;
  h: number;
  geometry: string;
  radius: number;
  fill?: string;
  stroke?: { color: string; width: number };
  paras: ShownPara[];
  insets: [number, number, number, number];
  anchor: string;
  wrap: boolean;
  scale: number;
  image?: Uint8Array;
  crop?: [number, number, number, number];
  chart?: El;
  /** From the layout. */
  fixed?: boolean;
  columns?: number[];
  rows?: { height: number; cells: { x: number; w: number; h: number; fill?: string; paras: ShownPara[]; insets: [number, number, number, number]; anchor: string; bottom?: { color: string; width: number } }[] }[];
}

type Props = Record<string, string>;

/** One slide with the parts behind it. */
class Reader {
  readonly layoutPart: string;
  readonly masterPart: string;
  readonly layout: El;
  readonly master: El;
  readonly slide: El;
  readonly scheme: Record<string, string> = {};
  readonly fonts: Record<string, string> = {};
  private readonly map: Props;

  constructor(
    readonly pkg: OfficePackage,
    readonly part: string,
  ) {
    const rel = (p: string, type: string): string => pkg.rels(p).find((r) => r.type === type)!.target;
    this.layoutPart = rel(part, "slideLayout");
    this.masterPart = rel(this.layoutPart, "slideMaster");
    this.slide = pkg.xml(part);
    this.layout = pkg.xml(this.layoutPart);
    this.master = pkg.xml(this.masterPart);
    const theme = pkg.xml(rel(this.masterPart, "theme"));
    for (const c of theme.all("a:clrScheme")[0]!.kids) this.scheme[c.name.slice(2)] = `#${c.kids[0]!.attrs.val!.toLowerCase()}`;
    this.fonts["+mj-lt"] = theme.all("a:majorFont")[0]!.at("a:latin")!.attrs.typeface!;
    this.fonts["+mn-lt"] = theme.all("a:minorFont")[0]!.at("a:latin")!.attrs.typeface!;
    this.map = this.slide.at("p:clrMapOvr/a:overrideClrMapping")?.attrs ?? this.master.at("p:clrMap")!.attrs;
  }

  color(holder: El | undefined): string | undefined {
    const c = holder?.kids.find((k) => /Clr$/.test(k.name));
    if (!c) return undefined;
    let hex = c.name === "a:srgbClr" ? `#${c.attrs.val!.toLowerCase()}` : c.name === "a:prstClr" ? (c.attrs.val === "white" ? "#ffffff" : "#000000") : this.scheme[this.map[c.attrs.val!] ?? c.attrs.val!]!;
    const mod = (n: string, none: number): number => (c.at(`a:${n}`) ? Number(c.at(`a:${n}`)!.attrs.val) / 100000 : none);
    if (c.kids.length) hex = modify(hex, mod("satMod", 1), mod("lumMod", 1), mod("lumOff", 0));
    return hex;
  }

  background(): string {
    for (const p of [this.slide, this.layout, this.master]) {
      const c = this.color(p.at("p:cSld/p:bg/p:bgPr/a:solidFill"));
      if (c) return c;
    }
    return "#ffffff";
  }

  /** The placeholder a shape stands on, on the layout and on the master. */
  behind(ph: El | undefined): El[] {
    if (!ph) return [];
    const kind = (e: El): string => ({ ctrTitle: "title" })[e.attrs.type ?? ""] ?? e.attrs.type ?? "obj";
    const find = (root: El, test: (e: El) => boolean): El | undefined => root.at("p:cSld/p:spTree")!.kids.find((k) => k.name === "p:sp" && k.all("p:ph").some(test));
    const on = find(this.layout, (e) => kind(e) === kind(ph) && (e.attrs.idx ?? "0") === (ph.attrs.idx ?? "0"));
    const base = { title: "title", ftr: "ftr", dt: "dt", sldNum: "sldNum" }[kind(ph)] ?? "body";
    return [on, find(this.master, (e) => kind(e) === base)].filter((e): e is El => !!e);
  }
}

function modify(hex: string, satMod: number, lumMod: number, lumOff: number): string {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as [number, number, number];
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  let l = (max + min) / 2;
  const d = max - min;
  let s = d ? d / (1 - Math.abs(2 * l - 1)) : 0;
  const h = !d ? 0 : max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  s = Math.min(1, s * satMod);
  l = Math.min(1, Math.max(0, l * lumMod + lumOff));
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs((h % 2) - 1));
  const [p, q, t] = h < 1 ? [c, x, 0] : h < 2 ? [x, c, 0] : h < 3 ? [0, c, x] : h < 4 ? [0, x, c] : h < 5 ? [x, 0, c] : [c, 0, x];
  return `#${[p, q, t].map((v) => Math.round((v + l - c / 2) * 255).toString(16).padStart(2, "0")).join("")}`;
}

/** Paragraphs with everything they inherit filled in. */
function readParas(r: Reader, body: El, lists: (El | undefined)[], slideNumber: number, part: string): ShownPara[] {
  const counters: { key: string; n: number }[] = [];
  return body.kids.filter((k) => k.name === "a:p").map((p) => {
    const pPr = p.at("a:pPr");
    const level = Number(pPr?.attrs.lvl ?? 0);
    const chain = [pPr, ...lists.map((l) => l?.at(`a:lvl${level + 1}pPr`))].filter((e): e is El => !!e);
    const attr = (n: string): string | undefined => chain.find((e) => e.attrs[n] !== undefined)?.attrs[n];
    const child = (test: RegExp): El | undefined => chain.map((e) => e.kids.find((k) => test.test(k.name))).find(Boolean);
    const spacing = (n: string): number => Number(child(new RegExp(`^a:${n}$`))?.kids[0]?.attrs.val ?? 0) / 100;
    const defaults = chain.slice(pPr ? 1 : 0).map((e) => e.at("a:defRPr")).filter((e): e is El => !!e);
    const look = (rPr: El | undefined): Omit<ShownRun, "text"> => {
      const all = [rPr, ...defaults].filter((e): e is El => !!e);
      const a = (n: string): string | undefined => all.find((e) => e.attrs[n] !== undefined)?.attrs[n];
      const link = rPr?.at("a:hlinkClick");
      const own = !link || link.all("ahyp:hlinkClr").length > 0;
      const face = all.map((e) => e.at("a:latin")).find(Boolean)?.attrs.typeface ?? "+mn-lt";
      const target = link && r.pkg.rels(part).find((x) => x.id === link.attrs["r:id"]);
      const highlight = r.color(rPr?.at("a:highlight"));
      return {
        size: Number(a("sz") ?? 1800) / 100, bold: a("b") === "1", italic: a("i") === "1", underline: a("u") === "sng" || !!link, strike: a("strike") === "sngStrike", baseline: Number(a("baseline") ?? 0) / 100000,
        color: own ? (all.map((e) => r.color(e.at("a:solidFill"))).find(Boolean) ?? "#000000") : r.scheme.hlink!, face: r.fonts[face] ?? face, ...(target ? { link: target.target } : {}), ...(highlight ? { highlight } : {}),
      };
    };
    const runs: ShownRun[] = [];
    for (const k of p.kids) {
      if (k.name === "a:r") runs.push({ ...look(k.at("a:rPr")), text: k.at("a:t")!.inner });
      else if (k.name === "a:fld") runs.push({ ...look(k.at("a:rPr")), text: k.attrs.type === "slidenum" ? String(slideNumber) : (k.at("a:t")?.inner ?? "") });
      else if (k.name === "a:br") runs.push({ ...look(k.at("a:rPr")), text: "", break: true });
    }
    if (!runs.length) runs.push({ ...look(p.at("a:endParaRPr")), text: "" });
    const sign = child(/^a:bu(None|Char|AutoNum)$/);
    counters.length = level + 1;
    let bullet: ShownPara["bullet"];
    if (sign && sign.name !== "a:buNone") {
      const color = r.color(child(/^a:buClr$/)) ?? runs[0]!.color;
      if (sign.name === "a:buChar") bullet = { text: sign.attrs.char!, color };
      else {
        const key = `${sign.attrs.type} ${sign.attrs.startAt ?? 1}`;
        const c = counters[level]?.key === key ? counters[level]! : (counters[level] = { key, n: Number(sign.attrs.startAt ?? 1) - 1 });
        c.n++;
        const n = sign.attrs.type!.startsWith("alphaLc") ? String.fromCharCode(96 + c.n) : String(c.n);
        bullet = { text: sign.attrs.type!.endsWith("Period") ? `${n}.` : sign.attrs.type!.endsWith("Both") ? `(${n})` : `${n})`, color };
      }
    }
    if (sign?.name !== "a:buAutoNum") counters[level] = undefined as never;
    const left = Number(attr("marL") ?? 0) / EMU;
    return { runs, level, align: attr("algn") ?? "l", left, first: left + Number(attr("indent") ?? 0) / EMU, before: spacing("spcBef"), after: spacing("spcAft"), lines: Number(child(/^a:lnSpc$/)?.kids[0]?.attrs.val ?? 100000) / 100000, ...(bullet ? { bullet } : {}) };
  });
}

/** The color a fill has on a slide, through its color map. */
export function themeColor(pkg: OfficePackage, slide: string, fill: El | undefined): string {
  return new Reader(pkg, slide).color(fill) ?? "";
}

/** Everything a slide shows, from the back to the front: the layout's own shapes, then the slide's. */
export function slideShapes(pkg: OfficePackage, part: string, number: number): { shapes: Shown[]; background: string; width: number; height: number } {
  const r = new Reader(pkg, part);
  const size = pkg.xml("ppt/presentation.xml").at("p:sldSz")!.attrs;
  const shapes: Shown[] = [];
  const read = (root: El, from: string, fixed: boolean): void => {
    for (const outer of root.at("p:cSld/p:spTree")!.kids.slice(2)) {
      const alt = outer.name === "mc:AlternateContent";
      const e = alt ? outer.at("mc:Fallback")!.kids[0]! : outer;
      const ph = e.all("p:ph")[0];
      if (fixed && ph) continue;
      const behind = fixed ? [] : r.behind(ph);
      const place = [e, ...behind].map((s) => s.at("p:xfrm") ?? s.at("p:spPr/a:xfrm")).find(Boolean)!;
      const [off, ext] = [place.at("a:off")!.attrs, place.at("a:ext")!.attrs];
      const spPr = e.at("p:spPr");
      const geometry = [e, ...behind].map((s) => s.at("p:spPr/a:prstGeom")).find(Boolean);
      const ln = spPr?.at("a:ln");
      const lineColor = r.color(ln?.at("a:solidFill"));
      const bodies = [e, ...behind].map((s) => s.at("p:txBody"));
      const bodyPr = (n: string, none: string): string => bodies.map((b) => b?.at("a:bodyPr")?.attrs[n]).find((v) => v !== undefined) ?? none;
      const base: Shown = {
        kind: "shape", name: e.all("p:cNvPr")[0]!.attrs.name!, x: Number(off.x) / EMU, y: Number(off.y) / EMU, w: Number(ext.cx) / EMU, h: Number(ext.cy) / EMU, geometry: geometry?.attrs.prst ?? "rect", radius: 0, paras: [],
        insets: ["tIns", "rIns", "bIns", "lIns"].map((n, i) => Number(bodyPr(n, i % 2 ? "91440" : "45720")) / EMU) as Shown["insets"], anchor: bodyPr("anchor", "t"), wrap: bodyPr("wrap", "square") !== "none", scale: Number(e.at("p:txBody/a:bodyPr/a:normAutofit")?.attrs.fontScale ?? 100000) / 100000,
        ...(ph ? { placeholder: ph.attrs.type ?? "obj" } : {}), ...(fixed ? { fixed } : {}),
      };
      const adj = geometry?.all("a:gd")[0]?.attrs.fmla;
      if (adj) base.radius = (Number(adj.slice(4)) / 100000) * Math.min(base.w, base.h);
      const fill = r.color(spPr?.at("a:solidFill"));
      if (fill) base.fill = fill;
      if (lineColor) base.stroke = { color: lineColor, width: Number(ln!.attrs.w ?? 9525) / EMU };
      if (e.name === "p:pic") {
        base.kind = "picture";
        base.image = pkg.files.get(pkg.rels(from).find((x) => x.id === e.at("p:blipFill/a:blip")!.attrs["r:embed"])!.target)!;
        const c = e.at("p:blipFill/a:srcRect")?.attrs;
        if (c) base.crop = [c.t, c.r, c.b, c.l].map((v) => Number(v ?? 0) / 100000) as Shown["crop"];
      } else if (e.name === "p:cxnSp") base.kind = "line";
      else if (e.name === "p:graphicFrame") {
        const chart = e.all("c:chart")[0];
        if (chart) {
          base.kind = "chart";
          base.chart = pkg.xml(pkg.rels(from).find((x) => x.id === chart.attrs["r:id"])!.target);
        } else {
          base.kind = "table";
          const grid = e.all("a:gridCol").map((c) => Number(c.attrs.w) / EMU);
          const rows = e.all("a:tr");
          const heights = rows.map((t) => Number(t.attrs.h) / EMU);
          base.columns = grid;
          const other = r.master.at("p:txStyles/p:otherStyle");
          base.rows = rows.map((t, y) => ({
            height: heights[y]!,
            cells: t.kids.flatMap((c, x) => {
              if (c.attrs.hMerge || c.attrs.vMerge) return [];
              const sum = (list: number[], at: number, n: number): number => list.slice(at, at + n).reduce((p, v) => p + v, 0);
              const tc = c.at("a:tcPr")!;
              const cellFill = r.color(tc.at("a:solidFill"));
              const lowest = rows[y + Number(c.attrs.rowSpan ?? 1) - 1]!.kids[x]!.at("a:tcPr/a:lnB")!;
              const under = r.color(lowest.at("a:solidFill"));
              return [{ x: sum(grid, 0, x), w: sum(grid, x, Number(c.attrs.gridSpan ?? 1)), h: sum(heights, y, Number(c.attrs.rowSpan ?? 1)), ...(cellFill ? { fill: cellFill } : {}), paras: readParas(r, c.at("a:txBody")!, [undefined, other], number, from), insets: ["marT", "marR", "marB", "marL"].map((n) => Number(tc.attrs[n]) / EMU) as Shown["insets"], anchor: tc.attrs.anchor ?? "t", ...(under ? { bottom: { color: under, width: Number(lowest.attrs.w) / EMU } } : {}) }];
            }),
          }));
        }
      } else if (bodies[0]) {
        const type = ph?.attrs.type;
        const style = r.master.at(`p:txStyles/p:${!ph || /^(dt|ftr|sldNum)$/.test(type ?? "") ? "other" : /itle$/.test(type ?? "") && type !== "subTitle" ? "title" : "body"}Style`);
        base.paras = readParas(r, bodies[0], [...bodies.map((b) => b?.at("a:lstStyle")), style], number, from);
        if (base.paras.some((p) => p.runs.some((x) => x.text))) base.kind = "text";
      }
      shapes.push(base);
    }
  };
  read(r.layout, r.layoutPart, true);
  read(r.slide, part, false);
  return { shapes, background: r.background(), width: Number(size.cx) / EMU, height: Number(size.cy) / EMU };
}

// ------------------------------------------------------------------ drawing

const rgb = (hex: string): Color => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as Color;
const faces = new Map<string, Font>();

function fontFor(face: string, bold: boolean, italic: boolean): Font {
  const key = `${face}|${bold}|${italic}`;
  let f = faces.get(key);
  if (!f) faces.set(key, (f = findSystemFont(face, { bold, italic }) ?? findSystemFont("Arial", { bold, italic }) ?? bundledFont("SansSerif", "Regular")));
  return f;
}

const glyph = (f: Font, ch: string): { f: Font; gid: number; w: number } => {
  const cp = ch.codePointAt(0)!;
  let font = f;
  if (!font.glyphForCodePoint(cp)) font = fallbackFor(cp) ?? f;
  const gid = font.glyphForCodePoint(cp);
  return { f: font, gid, w: font.advance(gid) / font.unitsPerEm };
};

interface Word {
  chars: { ch: string; run: ShownRun; w: number }[];
  width: number;
  space: boolean;
}

function drawText(page: PdfPage, H: number, paras: ShownPara[], box: { x: number; y: number; w: number; h: number }, insets: Shown["insets"], anchor: string, wrap: boolean, scale: number): number {
  const width = wrap ? box.w - insets[1] - insets[3] : 1e6;
  type Line = { words: Word[]; width: number; height: number; size: number; para: ShownPara; first: boolean; before: number; last: boolean };
  const lines: Line[] = [];
  const sizeOf = (r: ShownRun): number => r.size * scale * (r.baseline ? 0.667 : 1);
  paras.forEach((p, n) => {
    const words: (Word | "break")[] = [];
    for (const r of p.runs) {
      if (r.break) words.push("break");
      const f = fontFor(r.face, r.bold, r.italic);
      for (const ch of r.text) {
        const space = ch === " " || ch === "\t";
        const at = words[words.length - 1];
        const w = glyph(f, ch).w * sizeOf(r);
        if (at && at !== "break" && at.space === space && !space) {
          at.chars.push({ ch, run: r, w });
          at.width += w;
        } else words.push({ chars: [{ ch, run: r, w }], width: w, space });
      }
    }
    const biggest = Math.max(...p.runs.map((r) => r.size * scale));
    const f = fontFor(p.runs[0]!.face, false, false);
    const height = biggest * ((f.ascent - f.descent + f.lineGap) / f.unitsPerEm) * p.lines;
    let line: Line = { words: [], width: 0, height, size: biggest, para: p, first: true, before: n ? p.before : 0, last: false };
    const push = (): void => {
      while (line.words[line.words.length - 1]?.space) line.width -= line.words.pop()!.width;
      lines.push(line);
      line = { words: [], width: 0, height, size: biggest, para: p, first: false, before: 0, last: false };
    };
    for (const w of words) {
      if (w === "break") {
        push();
        continue;
      }
      const start = line.first && !p.bullet ? p.first : p.left;
      if (!w.space && line.words.length && start + line.width + w.width > width) push();
      if (w.space && !line.words.length && !line.first) continue;
      line.words.push(w);
      line.width += w.width;
    }
    line.last = true;
    push();
    lines[lines.length - 1]!.height += p.after;
  });
  const total = lines.reduce((s, l) => s + l.height + l.before, 0);
  const room = box.h - insets[0] - insets[2];
  let y = box.y + insets[0] + (anchor === "ctr" ? (room - total) / 2 : anchor === "b" ? room - total : 0);
  for (const l of lines) {
    y += l.before;
    const p = l.para;
    const inner = wrap ? width : box.w - insets[1] - insets[3];
    const start = l.first && !p.bullet ? p.first : p.left;
    const slack = inner - start - l.width;
    let x = box.x + insets[3] + start + (p.align === "ctr" ? slack / 2 : p.align === "r" ? slack : 0);
    const gaps = l.words.filter((w) => w.space).length;
    const stretch = p.align === "just" && !l.last && gaps ? slack / gaps : 0;
    const base = y + (l.height - (l.last ? p.after : 0)) * 0.78;
    if (l.first && p.bullet) {
      const f = fontFor(p.runs[0]!.face, false, false);
      let bx = box.x + insets[3] + p.first;
      for (const ch of p.bullet.text) {
        const g = glyph(f, ch);
        page.glyphs(g.f, l.size, bx, H - base, [g.gid], [g.w * l.size], [ch], rgb(p.bullet.color));
        bx += g.w * l.size;
      }
    }
    for (const w of l.words) {
      const from = x;
      const r = w.chars[0]!.run;
      if (r.highlight) page.rect(x, H - base - r.size * 0.25, w.width, r.size * 1.15, rgb(r.highlight));
      for (const c of w.chars) {
        const f = fontFor(c.run.face, c.run.bold, c.run.italic);
        const g = glyph(f, c.ch);
        const s = sizeOf(c.run);
        if (c.ch.trim()) page.glyphs(g.f, s, x, H - base + c.run.baseline * c.run.size, [g.gid], [c.w], [c.ch], rgb(c.run.color));
        x += c.w;
      }
      if (w.space) x += stretch;
      if (r.underline) page.rect(from, H - base - r.size * 0.14, x - from, Math.max(0.6, r.size * 0.05), rgb(r.color));
      if (r.strike) page.rect(from, H - base + r.size * 0.25, x - from, Math.max(0.6, r.size * 0.05), rgb(r.color));
    }
    y += l.height;
  }
  return total;
}

function outline(s: { x: number; y: number; w: number; h: number; geometry: string; radius: number }, H: number): PathCommand[] {
  const [x0, x1, y0, y1] = [s.x, s.x + s.w, H - s.y - s.h, H - s.y];
  if (s.geometry !== "ellipse" && !s.radius) return [["M", x0, y0], ["L", x1, y0], ["L", x1, y1], ["L", x0, y1], ["Z"]];
  const [rx, ry] = s.geometry === "ellipse" ? [s.w / 2, s.h / 2] : [s.radius, s.radius];
  const [kx, ky] = [rx * 0.4477, ry * 0.4477];
  return [["M", x0 + rx, y0], ["L", x1 - rx, y0], ["C", x1 - kx, y0, x1, y0 + ky, x1, y0 + ry], ["L", x1, y1 - ry], ["C", x1, y1 - ky, x1 - kx, y1, x1 - rx, y1], ["L", x0 + rx, y1], ["C", x0 + kx, y1, x0, y1 - ky, x0, y1 - ry], ["L", x0, y0 + ry], ["C", x0, y0 + ky, x0 + kx, y0, x0 + rx, y0], ["Z"]];
}

/** A rough drawing of a chart from its cached values: enough to see the kind, the colours and the numbers' order. */
function drawChart(page: PdfPage, H: number, s: Shown, r: Reader): void {
  const chart = s.chart!;
  const plot = chart.at("c:chart/c:plotArea")!;
  const ink = r.color(chart.at("c:txPr/a:p/a:pPr/a:defRPr/a:solidFill")) ?? "#000000";
  const label = (t: string, x: number, y: number, align = "ctr", w = 200, size = 10): void => {
    const look: ShownRun = { text: t, size, color: ink, bold: false, italic: false, underline: false, strike: false, face: "Arial", baseline: 0 };
    drawText(page, H, [{ runs: [look], level: 0, align, left: 0, first: 0, before: 0, after: 0, lines: 1 }], { x: align === "ctr" ? x - w / 2 : align === "r" ? x - w : x, y, w, h: 12 }, [0, 0, 0, 0], "t", true, 1);
  };
  const title = chart.at("c:chart/c:title");
  if (title) label(title.inner, s.x + s.w / 2, s.y + 4, "ctr", s.w, 14);
  const area = { x: s.x + 50, y: s.y + 28, w: s.w - 180, h: s.h - 70 };
  const names: [string, string][] = [];
  const points = (e: El | undefined): string[] => {
    const out: string[] = [];
    for (const p of e?.all("c:pt") ?? []) out[Number(p.attrs.idx)] = p.inner;
    return out;
  };
  const color = (e: El): string => r.color(e.at("c:spPr/a:solidFill")) ?? r.color(e.at("c:spPr/a:ln/a:solidFill")) ?? r.color(e.at("c:marker/c:spPr/a:solidFill")) ?? "#ff00ff";
  const groups = plot.kids.filter((k) => /Chart$/.test(k.name));
  const values = groups.flatMap((g) => g.all("c:ser").flatMap((x) => points(x.at("c:val") ?? x.at("c:yVal")).map(Number)));
  const grouping = groups[0]!.at("c:grouping")?.attrs.val ?? "";
  const stacked = /tacked/.test(grouping);
  const series = groups[0]!.all("c:ser").map((x) => points(x.at("c:val") ?? x.at("c:yVal")).map(Number));
  const sums = (series[0] ?? []).map((_, i) => series.reduce((n, v) => n + (v[i] || 0), 0));
  const percent = grouping === "percentStacked";
  const top = percent ? 1 : Math.max(...(stacked ? sums : []), ...values.filter(Number.isFinite)) * 1.1;
  if (/pie|doughnut/.test(groups[0]!.name)) {
    const ser = groups[0]!.all("c:ser")[0]!;
    const v = points(ser.at("c:val")).map(Number);
    const all = v.reduce((a, b) => a + b, 0);
    const R = Math.min(area.w, area.h) / 2;
    const [cx, cy] = [area.x + area.w / 2, area.y + area.h / 2];
    let a = -Math.PI / 2;
    v.forEach((n, i) => {
      const to = a + (n / all) * 2 * Math.PI;
      const c = r.color(ser.all("c:dPt")[i]!.at("c:spPr/a:solidFill"))!;
      const d: PathCommand[] = [["M", cx, H - cy]];
      for (let k = 0; k <= 40; k++) d.push(["L", cx + R * Math.cos(a + ((to - a) * k) / 40), H - (cy + R * Math.sin(a + ((to - a) * k) / 40))]);
      page.path([...d, ["Z"]], { fill: rgb(c) });
      names.push([points(ser.at("c:cat"))[i] ?? "", c]);
      a = to;
    });
    if (groups[0]!.name === "c:doughnutChart") page.path(outline({ x: cx - R * 0.58, y: cy - R * 0.58, w: R * 1.16, h: R * 1.16, geometry: "ellipse", radius: 0 }, H), { fill: rgb(r.background()) });
  } else {
    page.rect(area.x, H - area.y - area.h, area.w, 0.8, rgb("#999999"));
    const cats = points(groups[0]!.all("c:ser")[0]!.at("c:cat"));
    const count = Math.max(1, ...series.map((x) => x.length));
    const flat = groups[0]!.at("c:barDir")?.attrs.val === "bar";
    const xs = groups[0]!.all("c:xVal").flatMap((x) => points(x).map(Number));
    const xMax = Math.max(1, ...xs);
    const bars = groups.filter((g) => g.name === "c:barChart").flatMap((g) => g.all("c:ser"));
    const bottom: number[] = [];
    for (const g of groups) {
      for (const ser of g.all("c:ser")) {
        const c = color(ser);
        names.push([ser.at("c:tx")!.all("c:v")[0]!.inner, c]);
        const v = points(ser.at("c:val") ?? ser.at("c:yVal")).map(Number);
        const x = points(ser.at("c:xVal")).map(Number);
        const line: PathCommand[] = [];
        v.forEach((raw, i) => {
          if (!Number.isFinite(raw)) return;
          const n = percent ? raw / sums[i]! : raw;
          const from = stacked && g === groups[0] ? (bottom[i] ?? 0) : 0;
          if (g.name === "c:barChart") {
            const slot = (flat ? area.h : area.w) / count;
            const wide = (slot * 0.7) / (stacked ? 1 : bars.length);
            const at = i * slot + slot * 0.15 + (stacked ? 0 : bars.indexOf(ser) * wide);
            const len = (n / top) * (flat ? area.w : area.h);
            const low = (from / top) * (flat ? area.w : area.h);
            if (flat) page.rect(area.x + low, H - area.y - at - wide, len, wide, rgb(c));
            else page.rect(area.x + at, H - area.y - area.h + low, wide, len, rgb(c));
          } else {
            const px = x.length ? area.x + (x[i]! / xMax) * area.w * 0.95 : area.x + ((i + 0.5) / count) * area.w;
            const py = area.y + area.h - ((from + n) / top) * area.h;
            if (g.name !== "c:scatterChart") line.push([line.length ? "L" : "M", px, H - py] as PathCommand);
            page.path(outline({ x: px - 3, y: py - 3, w: 6, h: 6, geometry: "ellipse", radius: 0 }, H), { fill: rgb(c) });
          }
          if (stacked && g === groups[0]) bottom[i] = from + n;
        });
        if (line.length) page.path(line, { stroke: rgb(c), lineWidth: 2 });
      }
    }
    cats.forEach((t, i) => (flat ? label(t, area.x - 4, area.y + ((i + 0.5) / count) * area.h - 6, "r", 60) : label(t, area.x + ((i + 0.5) / count) * area.w, area.y + area.h + 4, "ctr", area.w / count)));
    label(String(Number(top.toPrecision(3))), area.x - 4, area.y, "r", 60);
  }
  if (chart.at("c:chart/c:legend")) names.forEach(([t, c], i) => {
    page.rect(s.x + s.w - 118, H - s.y - 40 - i * 16, 8, 8, rgb(c));
    label(t, s.x + s.w - 106, s.y + 30 + i * 16, "l", 100);
  });
}

/** One slide as a PNG. */
export function drawSlide(pkg: OfficePackage, part: string, number: number, dpi = 72): Uint8Array {
  const { shapes, background, width: W, height: H } = slideShapes(pkg, part, number);
  const writer = createRasterWriter({ dpi });
  const page = writer.addPage(W, H);
  page.rect(0, 0, W, H, rgb(background));
  for (const s of shapes) {
    const path = outline(s, H);
    if (s.kind === "line") {
      if (s.stroke) page.path([["M", s.x, H - s.y], ["L", s.x + s.w, H - s.y - s.h]], { stroke: rgb(s.stroke.color), lineWidth: s.stroke.width });
      continue;
    }
    if (s.kind === "picture") {
      const c = s.crop ?? [0, 0, 0, 0];
      const [w, h] = [s.w / (1 - c[1] - c[3]), s.h / (1 - c[0] - c[2])];
      page.save();
      page.clip(path);
      // The rasterizer has no GIF: a gray field stands for it.
      if (s.image![0] === 0x47) page.rect(s.x, H - s.y - s.h, s.w, s.h, rgb("#bbbbbb"));
      else page.image(writer.addImage(s.image!), s.x - c[3] * w, H - (s.y - c[0] * h) - h, w, h);
      page.restore();
      continue;
    }
    if (s.fill || s.stroke) page.path(path, { ...(s.fill ? { fill: rgb(s.fill) } : {}), ...(s.stroke ? { stroke: rgb(s.stroke.color), lineWidth: s.stroke.width } : {}) });
    if (s.kind === "chart") drawChart(page, H, s, new Reader(pkg, part));
    if (s.kind === "table") {
      let y = s.y;
      for (const row of s.rows!) {
        for (const c of row.cells) {
          const at = { x: s.x + c.x, y, w: c.w, h: c.h };
          if (c.fill) page.rect(at.x, H - at.y - at.h, at.w, at.h, rgb(c.fill));
          if (c.bottom) page.rect(at.x, H - at.y - at.h - c.bottom.width / 2, at.w, c.bottom.width, rgb(c.bottom.color));
          drawText(page, H, c.paras, at, c.insets, c.anchor, true, 1);
        }
        y += row.height;
      }
    }
    if (s.kind === "text") drawText(page, H, s.paras, s, s.insets, s.anchor, s.wrap, s.scale);
  }
  writer.finish();
  return writer.pages[0]!.png();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [file, folder, ...only] = process.argv.slice(2);
  const pkg = new OfficePackage(readFileSync(file!));
  mkdirSync(folder!, { recursive: true });
  pkg.slides().forEach((part, i) => {
    if (!only.length || only.includes(String(i + 1))) writeFileSync(join(folder!, `slide-${String(i + 1).padStart(2, "0")}.png`), drawSlide(pkg, part, i + 1));
  });
}
