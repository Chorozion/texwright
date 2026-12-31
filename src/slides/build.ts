/**
 * A document as a deck: which content goes on which slide, which layout it gets, and where the
 * title, the body, the footnotes and the footer stand.
 *
 * Headings start slides, as in pandoc: the level the content uses most deeply down to 2 (or
 * `slide-level`) starts slides, levels above it start section slides, `---` starts a slide without
 * a title. flow.ts makes the content fit; what it cannot fit, check.ts reports.
 *
 * sx!: the number of slides is bounded (MAX_SLIDES), so a hostile document cannot ask for a million.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import { documentTitle, type Attr, type Block, type Inline, type Pos, plainText } from "../ast.js";
import type { Brand } from "../brand.js";
import { closestFix } from "../fixes.js";
import { place as placeFinding } from "../quality/findings.js";
import type { ImagePolicy } from "../write/assets.js";
import type { WriteContext } from "../write/html.js";
import { contrastOf, mix, readable } from "./color.js";
import { type ColumnSpec, type ColumnsItem, Converter, type Item, type Palette, type ParaSpec, type PictureItem, type Span, type TextItem, darkOf, paletteOf } from "./content.js";
import { facesOf } from "./faces.js";
import { Flow, type Scale, type Stack, anchorsIn, notesIn } from "./flow.js";
import { Measurer } from "./measure.js";
import { type DeckScene, type ImageBox, SLIDE_LAYOUTS, type SlideBox, type SlideLayoutName, type SlidePara, type SlideScene } from "./types.js";

const MAX_SLIDES = 1000;
/** Share of the body's height that content may fill before it counts as full: PowerPoint's lines can come out a little taller. */
const FILL = 0.97;
/** Below this share of the brand's size a deck reads better with one more slide than with smaller text. */
const SOFT_FLOOR = 0.85;
const TITLE_TOP = 34;
const TITLE_HEIGHT = 66;
const BODY_TOP = 112;
const FOOTER_SIZE = 11;

interface Frame {
  kind: "title" | "section" | "content";
  title?: Inline[];
  subtitle?: Inline[];
  attr?: Attr;
  id?: string;
  blocks: Block[];
  pos?: Pos;
  /** Made here, not written by the author: agenda, abstract, references. */
  made?: "agenda" | "references";
  /** Anchors of blocks taken apart on the way. */
  anchors: string[];
}

type HeadingBlock = Extract<Block, { t: "Heading" }>;
type DivBlock = Extract<Block, { t: "Div" }>;

/** The block as a Div of a class, or undefined. */
const div = (b: Block, cls: string): DivBlock | undefined => (b.t === "Div" && b.attr.classes?.includes(cls) ? b : undefined);
const has = (b: Block, cls: string): boolean => !!div(b, cls);

/** Speaker notes anywhere in a slide's blocks. */
function notesOf(blocks: readonly Block[], depth = 0): Block[] {
  if (depth > 40) return [];
  return blocks.flatMap((b): Block[] => (b.t !== "Div" ? [] : has(b, "notes") ? b.blocks : notesOf(b.blocks, depth + 1)));
}

/** The heading level that starts slides. */
function slideLevel(ctx: WriteContext, blocks: readonly Block[]): number {
  const asked = ctx.doc.meta.extra?.["slide-level"];
  if (asked !== undefined && asked !== null) {
    const n = Number(asked);
    if (Number.isInteger(n) && n >= 1 && n <= 6) return n;
    ctx.diagnostics.add("OPT001", `slide-level is ${JSON.stringify(asked)}; it must be a whole number from 1 to 6`, undefined, { hint: "Remove it to start slides at level 2 headings (or at the only level in use)" });
  }
  const levels = new Set(blocks.filter((b): b is HeadingBlock => b.t === "Heading").map((b) => b.level));
  if (levels.has(2) || !levels.size) return 2;
  return Math.min(...levels);
}

function framesOf(ctx: WriteContext): Frame[] {
  const { meta } = ctx.doc;
  let blocks = ctx.doc.blocks;
  const level = slideLevel(ctx, blocks);
  const frames: Frame[] = [];
  const headings = blocks.filter((b): b is HeadingBlock => b.t === "Heading");
  // In beamer frames are the unnumbered level 2 headings; \subsection only divides the outline.
  const beamer = meta.extra?.documentclass === "beamer";
  const isPart = (h: HeadingBlock): boolean => beamer && h.level > 1 && h.numbered !== false;

  let title = meta.title;
  let titleId: string | undefined;
  let titlePos: Pos | undefined;
  // sx: a deck without a title in its front matter whose first heading is its only level 1 heading
  // has its title there, not a section.
  const top = headings[0];
  if (!title && top?.level === 1 && level > 1 && blocks[0] === top && headings.filter((h) => h.level === 1).length === 1) {
    title = top.content;
    titleId = top.id;
    titlePos = top.pos;
    const next = blocks.findIndex((b, k) => k > 0 && (b.t === "Heading" || b.t === "HorizontalRule"));
    const intro = blocks.slice(1, next < 0 ? undefined : next);
    const first = intro.find((b) => b.t === "Para");
    const frame: Frame = { kind: "title", title, blocks: intro.filter((b) => has(b, "notes")), anchors: [], ...(titleId ? { id: titleId } : {}), ...(titlePos ? { pos: titlePos } : {}) };
    const rest = intro.filter((b) => !has(b, "notes"));
    if (meta.subtitle) frame.subtitle = meta.subtitle;
    else if (rest.length === 1 && first?.t === "Para") {
      frame.subtitle = first.content;
      rest.length = 0;
    }
    frames.push(frame);
    if (rest.length) frames.push({ kind: "content", blocks: rest, anchors: [] });
    blocks = next < 0 ? [] : blocks.slice(next);
  } else if (title || meta.subtitle) {
    frames.push({ kind: "title", title: title ?? [], ...(meta.subtitle ? { subtitle: meta.subtitle } : {}), blocks: [], anchors: [] });
  }
  if (meta.abstract?.length) frames.push({ kind: "content", title: [{ t: "Text", text: "Abstract" }], blocks: meta.abstract, anchors: [] });
  if (meta.toc && !blocks.some((b) => b.t === "TOC")) frames.push({ kind: "content", title: [{ t: "Text", text: "Agenda" }], blocks: [{ t: "TOC" }], made: "agenda", anchors: [] });

  /** Anchors of headings that show nothing themselves. */
  const waiting: string[] = [];
  let cur: Frame | undefined;
  let afterRule = false;
  const open = (f: Frame): Frame => {
    frames.push(f);
    return (cur = f);
  };
  for (const b of blocks) {
    if (b.t === "HorizontalRule" || b.t === "PageBreak") {
      cur = undefined;
      afterRule = true;
      continue;
    }
    const untitled = div(b, "frame");
    if (untitled) {
      // A beamer frame without a title.
      open({ kind: "content", blocks: untitled.blocks, attr: untitled.attr, anchors: untitled.attr.id ? [untitled.attr.id] : [], ...(untitled.pos ? { pos: untitled.pos } : {}) });
      cur = undefined;
      afterRule = false;
      continue;
    }
    if (b.t === "Heading") {
      const base = { title: b.content, blocks: [], anchors: [], ...(b.attr ? { attr: b.attr } : {}), ...(b.id ? { id: b.id } : {}), ...(b.pos ? { pos: b.pos } : {}) };
      if (isPart(b)) {
        // Its anchor goes to the slide that follows.
        if (b.id) waiting.push(b.id);
        cur = undefined;
        continue;
      }
      if (b.level < level) {
        open({ kind: "section", ...base });
        afterRule = false;
        continue;
      }
      // "---" followed by a deeper heading: that heading is the slide's title.
      if (b.level === level || (afterRule && !cur)) {
        open({ kind: "content", ...base, anchors: waiting.splice(0) });
        afterRule = false;
        continue;
      }
    }
    if (!cur) {
      // Notes after a title slide or before anything else belong to the slide before them.
      const last = frames[frames.length - 1];
      if (has(b, "notes") && last && !afterRule) {
        last.blocks.push(b);
        continue;
      }
      open({ kind: "content", blocks: [], anchors: waiting.splice(0), ...("pos" in b && b.pos ? { pos: b.pos } : {}) });
      afterRule = false;
    }
    cur!.blocks.push(b);
  }
  // A list of contents on a slide of its own is the agenda, titled or not.
  for (const f of frames) if (f.kind === "content" && !f.title && f.blocks.length && f.blocks.every((b) => b.t === "TOC" || has(b, "notes")) && f.blocks.some((b) => b.t === "TOC")) f.title = [{ t: "Text", text: "Agenda" }];
  const extra = ctx.doc.meta.extra?.["reference-section-title"];
  const placed = (list: readonly Block[]): boolean => list.some((b) => b.t === "Bibliography" || (b.t === "Div" && placed(b.blocks)));
  if (ctx.citations.bibliography.length && !placed(ctx.doc.blocks)) frames.push({ kind: "content", title: [{ t: "Text", text: typeof extra === "string" ? extra : "References" }], blocks: [{ t: "Bibliography" }], made: "references", anchors: [] });
  return frames;
}

/** The theme the document gives its diagrams, or the dark one on a dark slide. */
function chartTheme(extra: Record<string, unknown> | undefined, brand: Brand): string | undefined {
  const asked = extra?.["diagram-theme"] ?? extra?.["mermaid-theme"] ?? extra?.diagramTheme;
  if (typeof asked === "string") return asked;
  return contrastOf("#ffffff", brand.colors.background) > contrastOf("#000000", brand.colors.background) ? "dark" : undefined;
}

export function buildScene(ctx: WriteContext, images: ImagePolicy, brand: Brand): DeckScene {
  return new Builder(ctx, images, brand).build();
}

class Builder {
  private readonly W: number;
  private readonly H = 540;
  private readonly M: number;
  private readonly colors: Palette;
  private readonly measurer: Measurer;
  private readonly flow: Flow;
  private readonly conv: Converter;
  private readonly slides: SlideScene[] = [];
  private readonly noteHeights = new Map<number, number>();
  private readonly missing = new Set<number>();
  private full = false;

  constructor(
    private readonly ctx: WriteContext,
    images: ImagePolicy,
    private readonly brand: Brand,
  ) {
    const asked = String(ctx.doc.meta.extra?.aspectratio ?? "").replace(":", "");
    const narrow = asked ? asked === "43" || asked === "32" || asked === "54" : brand.slides.size === "4:3";
    this.W = narrow ? 720 : 960;
    this.M = narrow ? 40 : 48;
    this.colors = paletteOf(brand.colors);
    this.measurer = new Measurer(facesOf(brand, images, ctx.diagnostics), ctx.macros, (cp) => this.missingChar(cp));
    this.flow = new Flow(this.measurer, brand, this.colors, (n) => this.noteHeight(n), chartTheme(ctx.doc.meta.extra, brand));
    this.conv = new Converter(ctx, images, this.colors);
  }

  private missingChar(cp: number): void {
    if (this.missing.has(cp) || this.missing.size > 50) return;
    this.missing.add(cp);
    this.ctx.diagnostics.add("FONT001", `No available font has the character U+${cp.toString(16).toUpperCase().padStart(4, "0")} (${String.fromCodePoint(cp)})`, undefined, { hint: "Set the brand's fonts to a family that has it, or replace the character" });
  }

  build(): DeckScene {
    const frames = framesOf(this.ctx);
    this.conv.contents = () => this.agenda(frames);
    for (const f of frames) {
      if (this.full) break;
      if (f.kind === "title") this.titleSlide(f);
      else if (f.kind === "section") this.sectionSlide(f);
      else this.contentSlides(f);
    }
    if (!this.slides.length) this.add({ layout: "blank", title: "", boxes: [], anchors: [] });
    this.finish();
    const { meta } = this.ctx.doc;
    const first = this.slides[0]!;
    const title = documentTitle(meta) || (first.layout === "title" ? first.title : "");
    const author = (meta.author ?? []).map((a) => plainText(a).trim()).filter(Boolean).join(", ");
    return {
      width: this.W,
      height: this.H,
      brand: this.brand,
      ...(title ? { title } : {}),
      ...(author ? { author } : {}),
      ...(meta.lang ? { lang: meta.lang } : {}),
      macros: this.ctx.macros,
      slides: this.slides,
    };
  }

  // ---------------------------------------------------------------- slides

  /** Adds a slide, or says that the deck is full. */
  private add(s: Omit<SlideScene, "number" | "background"> & { background?: string }): SlideScene | undefined {
    if (this.slides.length >= MAX_SLIDES) {
      if (!this.full) this.ctx.diagnostics.add("SLD004", `The deck stops at ${MAX_SLIDES} slides; the rest of the document is left out`, s.pos, { severity: "error", hint: "Split the document into several decks, or write it as a PDF document with slides: false" });
      this.full = true;
      return undefined;
    }
    const slide: SlideScene = { ...s, number: this.slides.length + 1, background: s.background ?? this.colors.background };
    this.slides.push(slide);
    return slide;
  }

  /** Entries of the agenda: the sections, or every slide when there are none. */
  private agenda(frames: readonly Frame[]): ParaSpec[] {
    const sections = frames.filter((f) => f.kind === "section" && f.title?.length);
    const list = sections.length > 1 ? sections : frames.filter((f) => f.kind === "content" && f.title?.length && !f.made && !f.blocks.some((b) => b.t === "TOC"));
    return list.map((f, k) => ({
      runs: this.conv.runs(f.title!, f.id ? { link: { url: `#${f.id}` } } : {}),
      level: 0, rel: 1, indent: 1, hanging: 0, before: 0.6,
      bullet: { kind: "number" as const, value: k + 1, color: this.colors.bullet },
      label: `${"0".repeat(String(list.length).length)}.`,
    }));
  }

  private onDark(): { background: string; text: string; soft: string } {
    const c = this.brand.colors;
    if (this.brand.slides.titleStyle === "light") return { background: c.background, text: readable(c.primary, c.background), soft: this.colors.muted };
    return { background: c.primary, text: readable(c.onPrimary, c.primary), soft: readable(mix(c.onPrimary, c.primary, 0.78), c.primary) };
  }

  /** Paragraph at a fixed size, for titles and the like. */
  private line(runs: Span[], size: number, o: Partial<SlidePara> = {}): SlidePara {
    return { runs: runs.map((r) => this.flow.run(r, size)), level: 0, size, indent: 0, hanging: 0, align: "left", lineSpacing: 1.15, spaceBefore: 0, spaceAfter: 0, ...o };
  }

  /** The largest size from `size` down to `least` at which the runs fit a height; at the end the least, however tall. */
  private fitted(runs: Span[], size: number, least: number, w: number, h: number, o: Partial<SlidePara> = {}, font: "heading" | "body" = "heading"): { para: SlidePara; height: number; size: number } {
    for (let s = size; ; s = Math.max(least, s - 2)) {
      const para = this.line(runs, s, o);
      const m = this.measurer.text([para], w, font);
      if ((m.height <= h + 0.5 && m.widest <= w) || s <= least) return { para, height: m.height, size: s };
    }
  }

  private plain(runs: readonly Span[]): string {
    return runs.map((r) => (r.lineBreak ? " " : r.text)).join("").replace(/\s+/g, " ").trim();
  }

  private logo(dark: boolean, x: number, y: number, maxW: number, maxH: number): ImageBox | undefined {
    const l = dark ? (this.brand.logoOnDark ?? undefined) : this.brand.logo;
    if (!l) return undefined;
    const [nw, nh] = l.natural ?? [l.width ?? maxW, maxH];
    if (!(nw > 0 && nh > 0)) return undefined;
    const k = Math.min(maxW / nw, maxH / nh);
    return { kind: "image", id: "", role: "logo", x, y, w: nw * k, h: nh * k, bytes: l.bytes, mime: l.mime, natural: [nw, nh], alt: l.alt };
  }

  /** The title slide: title and subtitle standing on the slide's middle, people and date below. */
  private titleSlide(f: Frame): void {
    const { meta } = this.ctx.doc;
    const tone = this.onDark();
    const x = this.M;
    const w = this.W - 2 * x;
    const boxes: SlideBox[] = [];
    const runs = this.conv.runs(f.title ?? []);
    const bold = runs.map((r) => ({ ...r, bold: true }));
    const big = this.brand.slides.titleSize * 1.4;
    const t = this.fitted(bold, big, this.brand.slides.titleSize * 0.7, w, 190);
    const h = Math.max(t.height, 60);
    const bottom = Math.max(290, 70 + h);
    if (runs.length) boxes.push(this.flow.textBox([t.para], x, bottom - h, w, { role: "title", h, valign: "bottom", font: "heading", color: tone.text, ...(f.pos ? { pos: f.pos } : {}) }));
    // A short bar in the accent colour over the title.
    if (runs.length && bottom - t.height - 26 > 100) boxes.unshift({ kind: "shape", id: "", role: "decoration", shape: "rect", x, y: bottom - t.height - 26, w: 56, h: 6, fill: readable(this.brand.colors.accent, tone.background, 1.6), overlapOk: true });
    let y = bottom + 14;
    const sub = f.subtitle ? this.conv.runs(f.subtitle) : [];
    if (sub.length) {
      const s = this.fitted(sub, this.brand.slides.bodySize * 1.15, this.flow.min, w, 90, { lineSpacing: 1.25 }, "body");
      boxes.push(this.flow.textBox([s.para], x, y, w, { role: "subtitle", color: tone.soft }));
      y += s.height + 14;
    }
    const people: SlidePara[] = [];
    const size = Math.max(this.flow.min, this.brand.slides.bodySize * 0.8);
    (meta.author ?? []).forEach((a, k) => {
      const org = meta.affiliation?.[k];
      const r = this.conv.runs(a);
      if (org?.length) r.push({ text: "  " }, ...this.conv.runs(org, { color: tone.soft }));
      if (r.length) people.push(this.line(r, size, { lineSpacing: 1.3 }));
    });
    // Many authors share one paragraph, so they stay on the slide.
    if (people.length > 3) people.splice(0, people.length, this.line((meta.author ?? []).flatMap((a, k) => [...(k ? [{ text: ", " }] : []), ...this.conv.runs(a)]), size, { lineSpacing: 1.3 }));
    if (meta.date?.length) people.push(this.line(this.conv.runs(meta.date, { color: tone.soft }), size, { lineSpacing: 1.3, spaceBefore: people.length ? 4 : 0 }));
    if (people.length) {
      const m = this.measurer.text(people, w, "body");
      boxes.push(this.flow.textBox(people, x, Math.max(y + 14, this.H - 56 - m.height), w, { role: "body", color: tone.text }));
    }
    const logo = this.logo(this.brand.slides.titleStyle !== "light", x, 44, 180, 44);
    if (logo) boxes.push(logo);
    const notes = notesOf(f.blocks);
    this.add({ layout: "title", title: this.plain(runs), background: tone.background, boxes, anchors: [...f.anchors, ...(f.id ? [f.id] : [])], ...(notes.length ? { notes } : {}), ...(f.pos ? { pos: f.pos } : {}) });
  }

  /** A section: its heading on the dark colour, with a short text under it. Longer content gets a slide of its own. */
  private sectionSlide(f: Frame): void {
    const notes = notesOf(f.blocks);
    const shown = f.blocks.filter((b) => !has(b, "notes"));
    let sub = this.subtitleOf(f);
    let rest = shown;
    const only = shown[0];
    if (!sub.length && shown.length === 1 && only?.t === "Para" && plainText(only.content).length <= 220) {
      const items = this.conv.items([only], 0);
      if (items.length === 1 && items[0]!.k === "text") {
        sub = (items[0] as TextItem).paras.flatMap((p) => p.runs);
        rest = [];
      }
    }
    this.banner("section", this.conv.runs(f.title ?? []), sub, f, rest.length ? [] : notes);
    if (rest.length) this.contentSlides({ ...f, kind: "content", blocks: f.blocks, anchors: [], id: undefined, attr: undefined, subtitle: undefined });
  }

  private banner(layout: "section", title: Span[], sub: Span[], f: Frame, notes: Block[]): void {
    const tone = this.onDark();
    const x = this.M;
    const w = this.W - 2 * x;
    const t = this.fitted(title.map((r) => ({ ...r, bold: true })), this.brand.slides.titleSize * 1.25, this.brand.slides.titleSize * 0.7, w, 200);
    const h = Math.max(t.height, 60);
    const bottom = Math.max(300, 70 + h);
    const boxes: SlideBox[] = [this.flow.textBox([t.para], x, bottom - h, w, { role: "title", h, valign: "bottom", font: "heading", color: tone.text, ...(f.pos ? { pos: f.pos } : {}) })];
    if (sub.length) {
      const s = this.fitted(sub, this.brand.slides.bodySize, this.flow.min, w, 150, { lineSpacing: 1.3 }, "body");
      boxes.push(this.flow.textBox([s.para], x, bottom + 14, w, { role: "subtitle", color: tone.soft }));
    }
    this.add({ layout, title: this.plain(title), background: tone.background, boxes, anchors: [...f.anchors, ...(f.id ? [f.id] : [])], ...(notes.length ? { notes } : {}), ...(f.pos ? { pos: f.pos } : {}) });
  }

  private subtitleOf(f: Frame): Span[] {
    const given = f.attr?.attrs?.subtitle;
    return f.subtitle ? this.conv.runs(f.subtitle) : given ? [{ text: given }] : [];
  }

  /** The layout the author asked for, by class or `layout=`. */
  private asked(f: Frame): SlideLayoutName | undefined {
    const names: readonly string[] = SLIDE_LAYOUTS;
    const cls = f.attr?.classes?.find((c) => names.includes(c));
    const given = f.attr?.attrs?.layout;
    if (given === undefined) return cls as SlideLayoutName | undefined;
    if (names.includes(given)) return given as SlideLayoutName;
    const near = closestFix(given, names);
    this.ctx.diagnostics.add("OPT001", `Unknown slide layout "${given}"; the layout is chosen from the content`, f.pos, {
      hint: `Layouts: ${names.join(", ")}`,
      ...(near ? { fix: { old: given, new: near.replacement, safe: near.safe } } : {}),
    });
    return cls as SlideLayoutName | undefined;
  }

  /** A slide's content; `{.dark}` sets it light on the brand's main colour. */
  private contentSlides(f: Frame): void {
    if (!f.attr?.classes?.includes("dark")) {
      this.content(f);
      return;
    }
    const usual = { ...this.colors };
    const theme = chartTheme(this.ctx.doc.meta.extra, this.brand);
    const dark = darkOf(this.brand.colors);
    Object.assign(this.colors, paletteOf(dark));
    this.flow.chartsIn(dark.chart, chartTheme(this.ctx.doc.meta.extra, { ...this.brand, colors: dark }));
    this.content(f);
    Object.assign(this.colors, usual);
    this.flow.chartsIn(this.brand.colors.chart, theme);
  }

  private content(f: Frame): void {
    const under = f.blocks.map((b) => div(b, "framesubtitle")).find((b) => b);
    if (under) {
      const p = under.blocks[0];
      const content = p && "content" in p && Array.isArray(p.content) ? (p.content as Inline[]) : [];
      f = { ...f, subtitle: content[0]?.t === "Emph" ? content[0].content : content, blocks: f.blocks.filter((b) => b !== under) };
    }
    const asked = this.asked(f);
    const notes = notesOf(f.blocks);
    const title = f.title ? this.conv.runs(f.title) : [];
    const sub = this.subtitleOf(f);
    let items = this.conv.items(f.blocks, 0);
    const frame: Slide = { title, sub, notes, anchors: [...f.anchors, ...(f.id ? [f.id] : [])], ...(f.pos ? { pos: f.pos } : {}) };

    if (asked === "title" || asked === "section") {
      const text = items.flatMap((i) => (i.k === "text" ? i.paras.flatMap((p, k) => [...(k ? [{ text: " " }] : []), ...p.runs]) : []));
      this.banner("section", title, sub.length ? sub : text, f, notes);
      return;
    }
    if (!items.length) {
      if (!title.length) {
        // A beamer title frame leaves only its notes: they belong to the slide before.
        const last = this.slides[this.slides.length - 1];
        if (last && notes.length) last.notes = [...(last.notes ?? []), ...notes];
        if (!notes.length || last) return;
      }
      if (title.length && asked !== "blank") {
        this.statement(frame, title, sub, true);
        return;
      }
    }
    const sole = items.length === 1 ? items[0] : undefined;
    const soleText = sole?.k === "text" && sole.paras.length === 1 && !sole.paras[0]!.bullet && sole.paras[0]!.kind !== "heading" ? sole.paras[0]! : undefined;
    if (asked === "statement" || (!asked && !title.length && soleText && this.plain(soleText.runs).length <= 160 && !notesIn(items).length)) {
      const all = items.flatMap((i) => (i.k === "text" ? i.paras : []));
      if (all.length && items.every((i) => i.k === "text")) {
        this.statement(frame, title.length ? title : all[0]!.runs, title.length ? joinParas(all) : joinParas(all.slice(1)), title.length > 0);
        return;
      }
    }
    const shown = f.blocks.filter((b) => !has(b, "notes"));
    const quote = shown.length === 1 && shown[0]!.t === "BlockQuote" ? shown[0]! : undefined;
    if ((asked === "quote" || (!asked && quote && !/^\s*\[!/.test(plainText((quote.blocks[0] as { content?: Inline[] }).content)))) && items.length === 1 && sole?.k === "text" && this.quote(frame, quote ? quote.blocks : shown)) return;

    let layout: SlideLayoutName = asked ?? "content";
    if (asked === "two-column" || asked === "comparison") {
      if (!items.some((i) => i.k === "columns")) items = [this.split(items)];
    }
    const only = items.length === 1 ? items[0]! : undefined;
    if (only?.k === "columns") {
      const titled = only.columns.map((c) => headOf(c));
      if (titled.every((t) => t !== undefined) && asked !== "two-column") {
        items = [{ ...only, columns: titled.map((t, k) => ({ ...only.columns[k]!, title: { ...t!.title, rel: 1.05 }, items: t!.items })) }];
        layout = "comparison";
      } else if (!asked || asked === "comparison") layout = "two-column";
    } else if (!asked && only?.k === "table") layout = "table";
    else if (!asked && only?.k === "picture") layout = only.pictures.some((p) => p.diagram || p.chart) ? "chart" : "image";
    if (asked === "image-text" || (!asked && layout === "content")) {
      const beside = this.beside(items, asked === "image-text");
      if (beside) {
        items = [beside];
        layout = "image-text";
      } else if (!asked) {
        // A chart with a line or two of text under or over it is still a chart slide.
        const pictures = items.filter((i) => i.k === "picture");
        if (pictures.length === 1 && (pictures[0] as PictureItem).pictures.some((p) => p.chart)) layout = "chart";
      }
    }
    this.fill(frame, items, layout);
  }

  /** Content without columns, halved for a layout that has two. */
  private split(items: Item[]): ColumnsItem {
    const pictures = items.filter((i) => i.k === "picture");
    if (pictures.length === 1 && items.length > 1) return { k: "columns", indent: 0, anchors: [], columns: [{ items: items.filter((i) => i.k !== "picture") }, { items: pictures }] };
    const parts: Item[] = items.flatMap((i): Item[] => (i.k === "text" ? i.paras.map((p, k) => ({ ...i, paras: [p], anchors: k ? [] : i.anchors })) : [i]));
    const paraOf = (i: Item) => (i.k === "text" ? i.paras[0]! : undefined);
    const starts = parts.map((_, k) => k).filter((k) => k > 0 && !(paraOf(parts[k - 1]!)?.keep) && (paraOf(parts[k]!)?.level ?? 0) === 0);
    const headed = starts.filter((k) => paraOf(parts[k]!)?.kind === "heading");
    const weight = parts.map((p) => (p.k === "text" ? 30 + this.plain(p.paras[0]!.runs).length : 200));
    const total = weight.reduce((a, b) => a + b, 0);
    const before = (k: number) => weight.slice(0, k).reduce((a, b) => a + b, 0);
    const near = (list: number[]) => list.reduce((best, k) => (Math.abs(before(k) - total / 2) < Math.abs(before(best) - total / 2) ? k : best), list[0]!);
    // Run-in headings are where the author sees two parts.
    const cut = headed.length ? near(headed) : starts.length ? near(starts) : parts.length;
    return { k: "columns", indent: 0, anchors: [], columns: [{ items: mergeText(parts.slice(0, cut)) }, { items: mergeText(parts.slice(cut)) }] };
  }

  /** Text with one picture that is not wide: side by side, in the order they were written. */
  private beside(items: Item[], forced: boolean): ColumnsItem | undefined {
    const at = items.findIndex((i) => i.k === "picture");
    if (at < 0 || items.filter((i) => i.k === "picture").length > 1 || items.length < 2) return undefined;
    const p = items[at] as PictureItem;
    const rest = items.filter((_, k) => k !== at);
    // A chart is drawn to fit, so its text decides: a list goes beside it, a sentence stands over or under it.
    const lines = rest.reduce((a, i) => a + (i.k === "text" ? i.paras.length : 2), 0);
    const chart = p.pictures.length === 1 && !!p.pictures[0]!.chart && !p.pictures[0]!.width && lines >= 2;
    const aspect = chart ? 1 : p.pictures.reduce((a, q) => a + q.natural[0] / q.natural[1], 0);
    if (!forced && (aspect > 1.9 || p.pictures.length > 1 || !rest.every((i) => i.k === "text" || i.k === "math" || i.k === "panel"))) return undefined;
    const text: ColumnSpec = { items: rest, share: aspect < 0.8 ? 0.6 : 0.5 };
    const media: ColumnSpec = { items: [p], share: 1 - text.share! };
    return { k: "columns", indent: 0, anchors: [], columns: at === 0 ? [media, text] : [text, media] };
  }

  /** One big sentence. */
  private statement(s: Slide, big: Span[], under: Span[], titled: boolean): void {
    const w = Math.min(this.W - 2 * this.M, 800);
    const t = this.fitted(big.map((r) => ({ ...r, bold: true })), this.brand.slides.titleSize * 1.15, this.brand.slides.titleSize * 0.65, w, 230, { lineSpacing: 1.2 });
    const u = under.length ? this.fitted(under, this.brand.slides.bodySize, this.flow.min, w, 150, { lineSpacing: 1.35 }, "body") : undefined;
    const total = t.height + (u ? 18 + u.height : 0);
    const y = Math.max(40, (this.H - total) / 2 - 10);
    const pos = s.pos ? { pos: s.pos } : {};
    const boxes: SlideBox[] = [this.flow.textBox([t.para], this.M, y, w, { role: titled ? "title" : "body", font: "heading", color: this.colors.primary, ...pos })];
    if (u) boxes.push(this.flow.textBox([u.para], this.M, y + t.height + 18, w, { role: titled ? "body" : "subtitle", color: this.colors.muted, ...pos }));
    this.add({ layout: "statement", title: this.plain(titled ? big : []), boxes, anchors: s.anchors, ...(s.notes.length ? { notes: s.notes } : {}), ...pos });
  }

  /** A quotation with its source; false when it is too long to stand alone. */
  private quote(s: Slide, blocks: Block[]): boolean {
    const paras = this.conv.items(blocks, 0).flatMap((i) => (i.k === "text" ? i.paras : []));
    if (!paras.length || paras.some((p) => p.bullet)) return false;
    let who: Span[] = [];
    const last = paras[paras.length - 1]!;
    if (paras.length > 1 && /^\s*(\u2014|\u2013|--?)\s*\S/.test(this.plain(last.runs))) {
      who = paras.pop()!.runs;
      who[0] = { ...who[0]!, text: who[0]!.text.replace(/^\s*(\u2014|\u2013|--?)\s*/, "") };
    }
    const w = Math.min(this.W - 2 * this.M, 780);
    const top = s.title.length ? BODY_TOP : 48;
    const room = this.H - 56 - top - (who.length ? 50 : 0);
    const size = this.brand.slides.bodySize * 1.4;
    let set: SlidePara[] = [];
    let height = Infinity;
    for (let z = size; height > room && z >= this.brand.slides.bodySize * 0.9; z -= 2) {
      set = paras.map((p, k) => this.line(p.runs.map((r) => ({ ...r, italic: false })), z, { lineSpacing: 1.35, spaceBefore: k ? z * 0.5 : 0, ...(p.pos ? { pos: p.pos } : {}) }));
      height = this.measurer.text(set, w, "heading").height;
    }
    if (height > room) return false;
    const by = who.length ? this.line(who, Math.max(this.flow.min, this.brand.slides.bodySize * 0.85), { lineSpacing: 1.3 }) : undefined;
    const byHeight = by ? 16 + this.measurer.text([by], w, "body").height : 0;
    const y = top + Math.max(0, (this.H - 56 - top - height - byHeight) / 2 - (s.title.length ? 0 : 8));
    const pos = s.pos ? { pos: s.pos } : {};
    const boxes: SlideBox[] = [...this.heading(s, false).boxes, this.flow.textBox(set, this.M, y, w, { role: "quote", font: "heading", color: this.colors.primary, ...pos })];
    if (by) boxes.push(this.flow.textBox([by], this.M, y + height + 16, w, { role: "attribution", color: this.colors.muted, ...pos }));
    this.add({ layout: "quote", title: this.plain(s.title), boxes, anchors: [...s.anchors, ...paras.flatMap((p) => p.anchors ?? [])], ...(s.notes.length ? { notes: s.notes } : {}), ...pos });
    return true;
  }

  /** Title and subtitle of a content slide, always in the same place, and where the body starts. */
  private heading(s: Slide, continued: boolean): { boxes: SlideBox[]; top: number } {
    if (!s.title.length) return { boxes: [], top: 48 };
    const w = this.W - 2 * this.M;
    const size = this.brand.slides.titleSize;
    const runs = s.title.map((r) => ({ ...r, bold: true }));
    if (continued) runs.push({ text: " (continued)", color: this.colors.muted } as (typeof runs)[number]);
    // One line first, a little smaller if that is all it takes; then two lines; then as many as it needs.
    let t = this.fitted(runs, size, Math.max(this.flow.min, size * 0.8), w, size * 1.2);
    if (t.height > size * 1.2) t = this.fitted(runs, size * 0.875, Math.max(this.flow.min, size * 0.7), w, TITLE_HEIGHT);
    if (t.height > TITLE_HEIGHT + 0.5) t = this.fitted(runs, size * 0.7, Math.max(this.flow.min, size * 0.5), w, 120);
    const pos = s.pos ? { pos: s.pos } : {};
    const sub = s.sub.length ? this.fitted(s.sub, this.brand.slides.bodySize * 0.9, this.flow.min, w, 30, { lineSpacing: 1.25 }, "body") : undefined;
    const h = sub ? t.height : Math.max(TITLE_HEIGHT, t.height);
    const boxes: SlideBox[] = [this.flow.textBox([t.para], this.M, TITLE_TOP, w, { role: "title", h, font: "heading", color: this.colors.primary, ...pos })];
    let bottom = TITLE_TOP + h;
    if (sub) {
      boxes.push(this.flow.textBox([sub.para], this.M, bottom + 2, w, { role: "subtitle", color: this.colors.muted, ...pos }));
      bottom += 2 + sub.height;
    }
    return { boxes, top: Math.max(BODY_TOP, bottom + (sub ? 20 : 12)) };
  }

  /** The body region's bottom: above the footer. */
  private get floor(): number {
    return this.H - 52;
  }

  /** Items on one slide, or as many as they need. */
  private fill(s: Slide, items: Item[], layout: SlideLayoutName): void {
    const w = this.W - 2 * this.M;
    const head = this.heading(s, false);
    if (layout === "blank") head.top = 48;
    const room = this.floor - head.top;
    const height = room * FILL;
    const { flow } = this;
    let told = 1;
    const place = (stack: Stack, page: readonly Item[], nth: number, scale: Scale, layout: SlideLayoutName): boolean => {
      const h = nth > 1 ? this.heading(s, true) : head;
      const boxes = this.placed(stack, h.top, layout);
      const title = this.plain(s.title);
      const shown = layout === "blank" ? [] : h.boxes;
      const notes = nth === 1 ? s.notes : [];
      const slide = this.add({
        layout,
        title: nth > 1 && title ? `${title} (continued)` : title,
        boxes: [...shown, ...boxes, ...this.footnotes(stack.notes)],
        anchors: [...(nth === 1 ? s.anchors : []), ...anchorsIn(page)],
        ...(notes.length ? { notes } : {}),
        ...(nth > 1 ? { continued: nth } : {}),
        ...(s.pos ? { pos: s.pos } : {}),
      });
      // Said once for content that goes on over several slides at the same size.
      if (slide && scale.text < 0.999 && scale.text !== told) this.shrunk(slide, scale, s.pos);
      told = scale.text;
      return !!slide;
    };

    const near = flow.fit(items, w, height, SOFT_FLOOR);
    if (near && !near.stack.wide) {
      const roomy = near.scale.text === 1 && near.scale.space === 1 && !this.brand.slides.bodyGiven;
      place(roomy ? flow.roomier(items, w, height, near.stack) : near.stack, items, 1, near.scale, layout);
      return;
    }
    if (flow.cramped(items, w)) {
      // Under each other, a table gets the whole width.
      this.fill(s, flow.uncolumned(items), "content");
      return;
    }
    const any = flow.fit(items, w, height);
    const two = flow.twoColumns(items, w, height, any && !any.stack.wide ? any.scale.text + 0.001 : 0);
    if (two) {
      if (layout === "content") layout = "two-column";
      place(two.stack, [two.item], 1, two.scale, layout);
      return;
    }
    if (any) {
      place(any.stack, items, 1, any.scale, layout);
      return;
    }
    // More slides, at full size unless slightly smaller text saves one.
    const left = MAX_SLIDES - this.slides.length + 1;
    const next = this.heading(s, true);
    const each = Math.min(height, (this.floor - next.top) * FILL);
    let scale: Scale = { text: 1, space: 1 };
    let cut = flow.pages(items, w, each, scale, left);
    if (cut.pages.length < 40) {
      const small = flow.pages(items, w, each, { text: SOFT_FLOOR, space: 0.8 }, left);
      if (small.pages.length < cut.pages.length) {
        cut = small;
        scale = { text: SOFT_FLOOR, space: 0.8 };
      }
    }
    const start = this.slides.length + 1;
    let placedAll = true;
    cut.pages.forEach((page, k) => {
      if (!placedAll) return;
      let used = scale;
      let stack = flow.stack(page, w, each, scale);
      if (stack.wide || stack.height + flow.notesHeight(stack.notes) > each + 0.5) {
        // Something that cannot be cut: as small as allowed, and what is still too big is reported.
        const f = flow.fit(page, w, each);
        const list = flow.scales();
        used = f?.scale ?? list[list.length - 1]!;
        stack = f?.stack ?? flow.stack(page, w, each, used);
      }
      // What is left of one column goes on across the whole slide.
      const kept = page.some((i) => i.k === "columns") || !["two-column", "comparison", "image-text"].includes(layout);
      placedAll = place(stack, page, k + 1, used, kept ? layout : "content");
    });
    const n = this.slides.length - start;
    if (n > 0) {
      const name = this.plain(s.title);
      placeFinding(this.ctx.diagnostics.add("SLD004", `Slide ${start}${name ? ` "${short(name)}"` : ""} has more than fits; it continues on ${n} more slide${n === 1 ? "" : "s"} (${start + 1}${n > 1 ? ` to ${start + n}` : ""})`, s.pos, { hint: "Cut the text, or give each part its own heading so every slide has its own title" }), { slide: start });
    }
  }

  private shrunk(slide: SlideScene, scale: Scale, pos: Pos | undefined): void {
    const size = Math.max(this.flow.min, Math.round(this.brand.slides.bodySize * scale.text * 2) / 2);
    placeFinding(this.ctx.diagnostics.add("SLD005", `Slide ${slide.number}${slide.title ? ` "${short(slide.title)}"` : ""}: text set at ${size} pt instead of ${this.brand.slides.bodySize} pt to fit`, pos, { hint: "Cut a line or two, or split the slide with another heading, to get the full size back" }), { slide: slide.number });
  }

  /** A stack's boxes on the slide. A picture alone is centred; text alone takes the whole region. */
  private placed(stack: Stack, top: number, layout: SlideLayoutName): SlideBox[] {
    const room = this.floor - top - this.flow.notesHeight(stack.notes);
    const foot = top + room;
    const boxes = stack.boxes.map((b) => ({ ...b, x: b.x + this.M, y: b.y + top }));
    if ((layout === "image" || layout === "chart") && stack.height < room && boxes.every((b) => b.role === "media" || b.role === "caption")) {
      const down = (room - stack.height) / 2;
      for (const b of boxes) b.y += down;
    }
    if (boxes.some((b) => b.role === "card") || layout === "image-text") {
      // Cards and a picture beside text stand a little below the title when there is room under them.
      const down = Math.min(48, Math.max(0, room - stack.height) * 0.3);
      for (const b of boxes) b.y += down;
      top += down;
    }
    if (layout === "image-text") {
      // The picture's middle stands on the text's when the text is the taller.
      const media = boxes.filter((b) => b.role === "media" || b.role === "caption");
      const text = boxes.filter((b) => !media.includes(b));
      const span = (list: SlideBox[]) => Math.max(0, ...list.map((b) => b.y + b.h)) - top;
      const down = Math.max(0, Math.min(span(text), foot - top) - span(media)) / 2;
      if (media.length && span(media) < span(text)) for (const b of media) b.y += down;
    }
    // Text with nothing under it reaches the region's foot, so there is room to type in PowerPoint.
    for (const b of boxes) {
      if (b.kind !== "text" || b.fill || !["body", "left", "right"].includes(b.role)) continue;
      const under = boxes.filter((o) => o !== b && o.x < b.x + b.w && b.x < o.x + o.w && o.y >= b.y + 1);
      const over = boxes.some((o) => o !== b && o.kind === "shape" && o.x <= b.x && o.x + o.w >= b.x + b.w && o.y <= b.y && o.y + o.h >= b.y + b.h);
      if (!under.length && !over) b.h = Math.max(b.h, foot - b.y);
    }
    return boxes;
  }

  // ---------------------------------------------------------------- footnotes, footer, links

  private notePara(n: number): SlidePara {
    const runs = this.conv.notes.get(n) ?? [];
    return this.line([{ text: `${n}`, script: "super" }, { text: " " }, ...runs], this.flow.min, { lineSpacing: 1.2 });
  }

  private noteHeight(n: number): number {
    let h = this.noteHeights.get(n);
    if (h === undefined) this.noteHeights.set(n, (h = this.measurer.text([this.notePara(n)], this.W - 2 * this.M, "body").height));
    return h;
  }

  private footnotes(notes: readonly number[]): SlideBox[] {
    if (!notes.length) return [];
    const paras = notes.map((n) => this.notePara(n));
    const box = this.flow.textBox(paras, this.M, 0, this.W - 2 * this.M, { role: "caption", color: this.colors.muted });
    return [{ ...box, y: this.floor - box.h }];
  }

  /** Footer, slide numbers, links between slides, and names for the boxes: everything that needs the whole deck. */
  private finish(): void {
    const where = new Map<string, number>();
    for (const s of this.slides) for (const a of s.anchors) if (!where.has(a)) where.set(a, s.number);
    const link = (runs: SlidePara["runs"]) => {
      for (const r of runs) {
        if (!r.link || !("url" in r.link) || !r.link.url.startsWith("#")) continue;
        const slide = where.get(safeDecode(r.link.url.slice(1)));
        if (slide) r.link = { slide };
        else delete r.link;
        if (r.text === "\u0000") r.text = slide ? String(slide) : "??";
      }
    };
    for (const s of this.slides) {
      const plain = !["title", "section", "blank"].includes(s.layout);
      if (plain) s.boxes.push(...this.footer(s.number, s.background));
      const count = new Map<string, number>();
      for (const b of s.boxes) {
        const n = (count.get(b.role) ?? 0) + 1;
        count.set(b.role, n);
        b.id = n === 1 ? b.role : `${b.role}-${n}`;
        if (b.kind === "text") for (const p of b.paras) link(p.runs);
        else if (b.kind === "table") for (const r of b.rows) for (const c of r.cells) for (const p of c.paras) link(p.runs);
      }
    }
  }

  private footer(n: number, behind: string): SlideBox[] {
    const color = readable(this.colors.muted, behind);
    const out: SlideBox[] = [];
    const y = this.H - 36;
    const h = 18;
    let x = this.M;
    const logo = this.logo(behind !== this.colors.background, x, y - 2, 110, 22);
    if (logo) {
      out.push(logo);
      x += logo.w + 14;
    }
    const line = (text: string, align: "left" | "right") => this.line([{ text }], FOOTER_SIZE, { align });
    if (this.brand.slides.footer) out.push(this.flow.textBox([line(this.brand.slides.footer, "left")], x, y, this.W - this.M - 60 - x, { role: "footer", h, valign: "middle", color }));
    if (this.brand.slides.numbers) out.push(this.flow.textBox([line(String(n), "right")], this.W - this.M - 50, y, 50, { role: "slide-number", h, valign: "middle", color }));
    return out;
  }
}

interface Slide {
  title: Span[];
  sub: Span[];
  notes: Block[];
  anchors: string[];
  pos?: Pos;
}

const short = (s: string): string => (s.length > 60 ? `${s.slice(0, 57).trimEnd()}...` : s);

function safeDecode(id: string): string {
  try {
    return decodeURIComponent(id);
  } catch {
    return id;
  }
}

function joinParas(paras: readonly ParaSpec[]): Span[] {
  return paras.flatMap((p, k) => [...(k ? [{ text: "", lineBreak: true } as Span] : []), ...p.runs]);
}

/** Neighbouring text items as one. */
function mergeText(items: readonly Item[]): Item[] {
  const out: Item[] = [];
  for (const i of items) {
    const last = out[out.length - 1];
    if (i.k === "text" && last?.k === "text") {
      last.paras.push(...i.paras);
      last.anchors.push(...i.anchors);
    } else out.push(i.k === "text" ? { ...i, paras: [...i.paras], anchors: [...i.anchors] } : i);
  }
  return out;
}

/** A column's own title: a heading, or a short bold line, with something under it. */
function headOf(c: ColumnSpec): { title: ParaSpec; items: Item[] } | undefined {
  const first = c.items[0];
  const p = first?.k === "text" ? first.paras[0] : undefined;
  if (!first || first.k !== "text" || !p || p.bullet || (first.paras.length < 2 && c.items.length < 2)) return undefined;
  const text = p.runs.reduce((a, r) => a + r.text.length, 0);
  if (p.kind !== "heading" && !(p.runs.length && p.runs.every((r) => r.bold) && text <= 48)) return undefined;
  const rest = first.paras.slice(1);
  return { title: { ...p, kind: "heading" }, items: [...(rest.length ? [{ ...first, paras: rest }] : []), ...c.items.slice(1)] };
}
