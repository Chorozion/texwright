/**
 * The plan for the deck's master and layouts: which placeholders each layout has, where they are
 * and how their text looks, which pictures and shapes belong to the layout rather than to a slide.
 *
 * What the deck's own slides agree on goes to the layout: the place most "content" slides give
 * their title is the layout's place for a title, and only slides that differ say so. "Reset slide"
 * then brings back the design the slide engine chose. Layouts the deck doesn't use get places
 * worked out from the brand's sizes, so that a person can still add such a slide.
 *
 * It reads the scene and decides; the XML is written elsewhere.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import type { Brand, BrandLogo } from "../../brand.js";
import { type BoxRole, type DeckScene, type ImageBox, SLIDE_LAYOUTS, type ShapeBox, type SlideBox, type SlideLayoutName, type SlidePara, type SlideScene, type TextBox } from "../../slides/types.js";
import { type ColorMap, type DeckColors, hex6, luminance, mapFor } from "./colors.js";
import { type FontRole, LEVELS, type LevelStyle, lineHeight, paraStyle, scaleOf } from "./style.js";
import type { BodyLook } from "./text.js";
import type { Rect } from "./units.js";

export type PlaceholderType = "title" | "ctrTitle" | "subTitle" | "body" | "pic" | "tbl" | "ftr" | "sldNum" | "dt";

export interface Placeholder {
  role: BoxRole | "date";
  name: string;
  /** Absent: a content placeholder, which takes text, a table, a chart or a picture. */
  type?: PlaceholderType;
  idx?: number;
  size?: "half" | "quarter";
  box: Rect;
  look: BodyLook;
  /** What the text inherits, by outline level. */
  levels: LevelStyle[];
  /** Levels are the master's body text rather than one style of its own. */
  list: boolean;
}

export interface LayoutPlan {
  name: SlideLayoutName;
  background: string;
  map: ColorMap;
  /** Text and background are swapped against the master. */
  flipped: boolean;
  placeholders: Placeholder[];
  /** The logo and shapes that every slide of the layout shows. */
  fixed: (ImageBox | ShapeBox)[];
}

export interface DeckPlan {
  master: { background: string; title: Placeholder; body: Placeholder; footer: Placeholder; date: Placeholder; number: Placeholder };
  layouts: Map<SlideLayoutName, LayoutPlan>;
}

interface Spec {
  role: BoxRole;
  name: string;
  type?: PlaceholderType;
  idx?: number;
  size?: "half" | "quarter";
}

/** Placeholders as PowerPoint's own layouts have them; the numbers are the ones its layouts use. */
const SPECS: Record<SlideLayoutName, Spec[]> = {
  title: [
    { role: "title", name: "Title", type: "ctrTitle" },
    { role: "subtitle", name: "Subtitle", type: "subTitle", idx: 1 },
  ],
  section: [
    { role: "title", name: "Title", type: "title" },
    { role: "subtitle", name: "Text", type: "body", idx: 1 },
  ],
  content: [
    { role: "title", name: "Title", type: "title" },
    { role: "body", name: "Content", idx: 1 },
  ],
  "two-column": [
    { role: "title", name: "Title", type: "title" },
    { role: "left", name: "Left content", idx: 1, size: "half" },
    { role: "right", name: "Right content", idx: 2, size: "half" },
  ],
  comparison: [
    { role: "title", name: "Title", type: "title" },
    { role: "left-title", name: "Left heading", type: "body", idx: 1 },
    { role: "left", name: "Left content", idx: 2, size: "half" },
    { role: "right-title", name: "Right heading", type: "body", idx: 3, size: "quarter" },
    { role: "right", name: "Right content", idx: 4, size: "quarter" },
  ],
  image: [
    { role: "title", name: "Title", type: "title" },
    { role: "media", name: "Picture", type: "pic", idx: 1 },
    { role: "caption", name: "Caption", type: "body", idx: 2, size: "half" },
  ],
  "image-text": [
    { role: "title", name: "Title", type: "title" },
    { role: "body", name: "Content", idx: 1, size: "half" },
    { role: "media", name: "Picture", type: "pic", idx: 13, size: "half" },
    { role: "caption", name: "Caption", type: "body", idx: 14, size: "quarter" },
  ],
  table: [
    { role: "title", name: "Title", type: "title" },
    { role: "media", name: "Table", type: "tbl", idx: 1 },
    { role: "caption", name: "Caption", type: "body", idx: 13, size: "quarter" },
  ],
  chart: [
    { role: "title", name: "Title", type: "title" },
    // Not a "chart" placeholder: this one also takes a chart that came as a picture.
    { role: "media", name: "Chart", idx: 1 },
    { role: "caption", name: "Caption", type: "body", idx: 13, size: "quarter" },
  ],
  quote: [
    { role: "title", name: "Title", type: "title" },
    { role: "quote", name: "Quote", type: "body", idx: 1 },
    { role: "attribution", name: "Attribution", type: "body", idx: 13, size: "quarter" },
  ],
  statement: [
    { role: "title", name: "Statement", type: "title" },
    { role: "body", name: "Text", type: "body", idx: 1 },
  ],
  blank: [],
};

/** Roles whose text follows the master's outline levels. */
const LISTS = new Set<BoxRole>(["body", "left", "right", "media"]);

/** Text roles that get a placeholder when a layout's slides have them and the table above doesn't. */
const EXTRA = new Set<BoxRole>(["subtitle", "body", "caption", "attribution", "quote", "left-title", "right-title"]);

/** The value most items agree on; the earliest of equals. */
function most<T, V>(items: readonly T[], value: (t: T) => V, key: (v: V) => string = (v) => JSON.stringify(v)): V | undefined {
  const count = new Map<string, { v: V; n: number }>();
  for (const t of items) {
    const v = value(t);
    const k = key(v);
    const c = count.get(k);
    if (c) c.n++;
    else count.set(k, { v, n: 1 });
  }
  let best: { v: V; n: number } | undefined;
  for (const c of count.values()) if (!best || c.n > best.n) best = c;
  return best?.v;
}

const rect = (b: Rect): Rect => ({ x: b.x, y: b.y, w: b.w, h: b.h });
const rectKey = (r: Rect): string => [r.x, r.y, r.w, r.h].map((v) => v.toFixed(2)).join(" ");
const isText = (b: SlideBox): b is TextBox => b.kind === "text";

/** The first box with a role: later ones ("body-2") stay ordinary boxes. */
export function firstOf(s: SlideScene, role: string): SlideBox | undefined {
  return s.boxes.find((b) => b.role === role);
}

/** A slide without a title whose words are the slide: the quote or the statement serves as its title. */
export function promotedRole(layout: SlideLayoutName, plan: LayoutPlan | undefined): BoxRole | undefined {
  if (layout !== "quote" && layout !== "statement") return undefined;
  const title = plan?.placeholders.find((p) => p.type === "title");
  return title && title.role !== "title" ? (title.role as BoxRole) : undefined;
}

export function planDeck(scene: DeckScene, colors: DeckColors): DeckPlan {
  const { brand } = scene;
  const W = scene.width;
  const H = scene.height;
  const by = new Map<SlideLayoutName, SlideScene[]>(SLIDE_LAYOUTS.map((n) => [n, []]));
  for (const s of scene.slides) by.get(s.layout)?.push(s);

  const boxes = (role: BoxRole, layouts: readonly SlideLayoutName[]): SlideBox[] => layouts.flatMap((l) => by.get(l)!.map((s) => firstOf(s, role)).filter((b): b is SlideBox => !!b));
  const usual = SLIDE_LAYOUTS.filter((l) => !["title", "section", "quote", "statement", "blank"].includes(l));

  // The frame: a margin, a title across the top, the body below it, a line for the footer.
  const M = Math.round(W * 0.055);
  const titleBox = most(boxes("title", usual), rect, rectKey) ?? { x: M, y: Math.round(H * 0.06), w: W - 2 * M, h: Math.round(brand.slides.titleSize * 1.9) };
  const footY = H - Math.round(H * 0.075);
  const bodyTop = titleBox.y + titleBox.h + Math.round(H * 0.03);
  const bodyBox = most(boxes("body", ["content"]), rect, rectKey) ?? { x: titleBox.x, y: bodyTop, w: titleBox.w, h: Math.max(60, footY - bodyTop - Math.round(H * 0.02)) };

  const look = (sample: readonly SlideBox[], valign: TextBox["valign"]): BodyLook => {
    const texts = sample.filter(isText);
    return { insets: most(texts, (b) => b.insets) ?? [0, 0, 0, 0], valign: most(texts, (b) => b.valign) ?? valign };
  };

  // ---- text styles

  const { text, primary, muted } = brand.colors;
  const base = (o: Partial<LevelStyle> & { size: number; color: string }): LevelStyle => {
    const font: FontRole = o.font ?? "body";
    return { bold: false, italic: false, align: "left", left: 0, first: 0, bullet: undefined, before: 0, after: 0, lines: 1.2 / lineHeight(brand.fonts.names[font]), ...o, color: hex6(o.color), font };
  };
  const single = (o: Partial<LevelStyle> & { size: number; color: string }): LevelStyle[] => Array.from({ length: LEVELS }, () => base(o));

  /** The usual look of the paragraphs a set of boxes starts with. Code and shrunken text say nothing about the design. */
  const sampled = (sample: readonly SlideBox[]): LevelStyle | undefined => {
    const texts = sample.filter(isText).filter((b) => b.paras.length > 0);
    const plain = texts.filter((b) => scaleOf(b) === 1);
    return most(plain.length ? plain : texts, (b) => paraStyle(b.paras[0]!, b, brand));
  };

  const listBoxes = scene.slides.flatMap((s) => s.boxes).filter((b): b is TextBox => isText(b) && LISTS.has(b.role) && scaleOf(b) === 1);
  const bodyLevels = listLevels(listBoxes, brand, base);

  // ---- placeholders

  /** Where a role goes, and how it looks, on a layout that no slide uses. */
  const fallback = (layout: SlideLayoutName, role: BoxRole, light: string): { box: Rect; valign: TextBox["valign"]; levels: LevelStyle[] } => {
    const { titleSize, bodySize, minSize } = brand.slides;
    const heading = (size: number, align: LevelStyle["align"] = "left"): LevelStyle[] => single({ size, color: light || primary, bold: true, font: "heading", align });
    const small = (o: Partial<LevelStyle> = {}): LevelStyle[] => single({ size: Math.max(minSize, Math.round(bodySize * 0.8)), color: light || muted, ...o });
    const b = bodyBox;
    const gap = Math.round(W * 0.035);
    const half = (b.w - gap) / 2;
    const left = { x: b.x, y: b.y, w: half, h: b.h };
    const right = { x: b.x + half + gap, y: b.y, w: half, h: b.h };
    const head = Math.round(bodySize * 1.9);
    const cap = Math.round(bodySize * 1.7);
    const wide = { x: titleBox.x, w: titleBox.w };
    const at = `${layout}/${role}`;
    if (role === "title" && (layout === "title" || layout === "section")) return { box: { ...wide, y: H * 0.26, h: H * 0.26 }, valign: "bottom", levels: heading(Math.round(titleSize * 1.35)) };
    if (role === "subtitle") return { box: { ...wide, y: H * 0.545, h: H * 0.2 }, valign: "top", levels: single({ size: Math.round(bodySize * 1.1), color: light || muted }) };
    if (at === "statement/title" || at === "statement/body") {
      if (role === "body") return { box: { ...wide, y: H * 0.64, h: H * 0.2 }, valign: "top", levels: small({ align: "center" }) };
      return { box: { ...wide, y: H * 0.26, h: H * 0.34 }, valign: "middle", levels: heading(Math.round(titleSize * 1.25), "center") };
    }
    if (role === "quote") return { box: { x: wide.x + gap, w: wide.w - 2 * gap, y: H * 0.24, h: H * 0.38 }, valign: "middle", levels: single({ size: Math.round(titleSize * 0.9), color: light || text, italic: true, font: "heading" }) };
    if (role === "attribution") return { box: { x: wide.x + gap, w: wide.w - 2 * gap, y: H * 0.65, h: cap }, valign: "top", levels: small() };
    if (role === "title") return { box: titleBox, valign: "middle", levels: heading(titleSize) };
    if (role === "left-title" || role === "right-title") return { box: { ...(role === "left-title" ? left : right), h: head }, valign: "bottom", levels: single({ size: bodySize, color: light || primary, bold: true, font: "heading" }) };
    if (role === "caption") return { box: layout === "image-text" ? { ...right, y: b.y + b.h - cap, h: cap } : { x: b.x, w: b.w, y: b.y + b.h - cap, h: cap }, valign: "top", levels: small({ align: layout === "image-text" ? "left" : "center" }) };
    const inComparison = layout === "comparison";
    const column = role === "left" || (layout === "image-text" && role === "body") ? left : role === "right" || (layout === "image-text" && role === "media") ? right : b;
    const short = role === "media" ? cap + 6 : 0;
    return { box: { ...column, y: column.y + (inComparison ? head + 6 : 0), h: column.h - (inComparison ? head + 6 : 0) - short }, valign: "top", levels: bodyLevels };
  };

  const make = (layout: SlideLayoutName, spec: Spec, light: string): Placeholder => {
    const samples = boxes(spec.role, [layout]);
    const other = fallback(layout, spec.role, light);
    const list = LISTS.has(spec.role) && spec.type !== "title" && !(layout === "statement");
    const own = sampled(samples);
    let levels = other.levels;
    if (list) levels = own && !own.bullet ? levels : listLevels(samples.filter(isText).filter((b) => scaleOf(b) === 1), brand, base, bodyLevels);
    else if (own) levels = Array.from({ length: LEVELS }, () => own);
    return { ...spec, box: most(samples, rect, rectKey) ?? other.box, look: look(samples, other.valign), levels, list };
  };

  // Footer, date and number are at one place on every layout; the deck's usual one if it has them.
  const footStyle = (role: BoxRole, align: LevelStyle["align"]): LevelStyle => sampled(boxes(role, usual)) ?? sampled(boxes(role, SLIDE_LAYOUTS)) ?? base({ size: Math.max(9, Math.round(brand.slides.bodySize * 0.55)), color: muted, align });
  const foot = (spec: Spec | (Omit<Spec, "role"> & { role: "date" }), box: Rect, align: LevelStyle["align"], from: readonly SlideLayoutName[]): Placeholder => {
    const samples = spec.role === "date" ? [] : boxes(spec.role, from).length ? boxes(spec.role, from) : boxes(spec.role, SLIDE_LAYOUTS);
    const style = spec.role === "date" ? { ...footStyle("footer", align), align } : (sampled(samples) ?? footStyle(spec.role, align));
    return { ...spec, box: most(samples, rect, rectKey) ?? box, look: look(samples, "middle"), levels: Array.from({ length: LEVELS }, () => style), list: false };
  };
  const third = titleBox.w / 3;
  const footH = Math.round(H * 0.045);
  const footers = (from: readonly SlideLayoutName[], idx: [number, number, number]): { footer: Placeholder; date: Placeholder; number: Placeholder } => {
    const footer = foot({ role: "footer", name: "Footer", type: "ftr", idx: idx[1], size: "quarter" }, { x: titleBox.x, y: footY, w: third * 1.5, h: footH }, "left", from);
    const number = foot({ role: "slide-number", name: "Slide number", type: "sldNum", idx: idx[2], size: "quarter" }, { x: titleBox.x + titleBox.w - third * 0.5, y: footY, w: third * 0.5, h: footH }, "right", from);
    // The date is not in the scene; it takes the room between the two, or a strip of its own above them.
    const lo = Math.min(footer.box.x + footer.box.w, number.box.x + number.box.w) + 6;
    const hi = Math.max(footer.box.x, number.box.x) - 6;
    const roomy = hi - lo >= 60;
    const date = foot({ role: "date", name: "Date", type: "dt", idx: idx[0], size: "half" }, roomy ? { x: lo, y: number.box.y, w: Math.min(hi - lo, third), h: number.box.h } : { x: titleBox.x + third, y: Math.max(0, Math.min(footer.box.y, number.box.y) - footH), w: third, h: footH }, "center", from);
    return { footer, date, number };
  };

  const layouts = new Map<SlideLayoutName, LayoutPlan>();
  for (const name of SLIDE_LAYOUTS) {
    const slides = by.get(name)!;
    const loud = (name === "title" || name === "section") && brand.slides.titleStyle === "dark";
    const background = hex6(most(slides, (s) => s.background) ?? (loud ? brand.colors.primary : brand.colors.background));
    const map = mapFor(colors, background);
    const flipped = map === colors.flipped;
    const light = flipped ? (luminance(background) === luminance(hex6(brand.colors.primary)) ? brand.colors.onPrimary : colors.scheme[map.tx1]) : "";
    let specs = SPECS[name];
    if (name === "quote" || name === "statement") {
      // Without a separate title, the words themselves are the title: Outline view and screen readers find them there.
      const main: BoxRole = name === "quote" ? "quote" : slides.some((s) => s.boxes.some((b) => b.role === "quote")) ? "quote" : "body";
      const titled = slides.some((s) => firstOf(s, "title"));
      if (!titled && (name === "quote" || slides.some((s) => firstOf(s, main)))) specs = [{ role: main, name: name === "quote" ? "Quote" : "Statement", type: "title" }, ...specs.filter((s) => s.role !== main && s.role !== "title")];
    }
    const placeholders = specs.map((s) => make(name, s, light));
    if (slides.length && name !== "blank") {
      let idx = 20;
      for (const role of EXTRA) {
        if (placeholders.some((p) => p.role === role)) continue;
        const having = slides.filter((s) => firstOf(s, role)?.kind === "text");
        if (having.length * 2 > slides.length) placeholders.push(make(name, { role, name: role[0]!.toUpperCase() + role.slice(1).replace("-", " "), type: "body", idx: idx++, size: "quarter" }, light));
      }
      // A place that no slide of the layout fills would show on none of them, but "Reset slide" would bring
      // it back over the content where the engine used that room. It stays only where the room is free.
      for (let i = placeholders.length - 1; i > 0; i--) {
        const p = placeholders[i]!;
        if (p.type === "title" || slides.some((s) => firstOf(s, p.role))) continue;
        if (slides.some((s) => s.boxes.some((b) => !b.overlapOk && overlap(b, p.box)))) placeholders.splice(i, 1);
      }
    }
    const f = footers(by.get(name)!.some((s) => firstOf(s, "footer") || firstOf(s, "slide-number")) ? [name] : usual, [10, 11, 12]);
    for (const p of [f.date, f.footer, f.number]) {
      if (flipped && !slides.some((s) => firstOf(s, p.role))) p.levels = p.levels.map((l) => ({ ...l, color: hex6(light) }));
      placeholders.push(p);
    }
    layouts.set(name, { name, background, map, flipped, placeholders, fixed: fixedBoxes(slides, brand, flipped, name, W, H, titleBox) });
  }

  const m = footers(usual, [2, 3, 4]);
  const content = layouts.get("content")!;
  // sx! The layout may have lost its body above, in a deck whose content slides hold pictures alone; the master has one always.
  const pick = (role: BoxRole): Placeholder => content.placeholders.find((p) => p.role === role) ?? make("content", SPECS.content.find((p) => p.role === role)!, "");
  const title: Placeholder = { ...pick("title"), type: "title" };
  // A deck of dark content slides on a light brand: the master stays in the brand's own colours.
  if (content.flipped) title.levels = single({ ...title.levels[0]!, color: primary });
  const master = { background: hex6(brand.colors.background, "#ffffff"), title, body: { ...pick("body"), type: "body" as const, idx: 1, levels: bodyLevels }, ...m };
  return { master, layouts };
}

function overlap(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w - 1 && b.x < a.x + a.w - 1 && a.y < b.y + b.h - 1 && b.y < a.y + a.h - 1;
}

/** The master's outline levels: what the deck's lists look like, and the same pattern carried on below them. */
function listLevels(boxes: readonly TextBox[], brand: Brand, base: (o: Partial<LevelStyle> & { size: number; color: string }) => LevelStyle, parent?: LevelStyle[]): LevelStyle[] {
  const { bodySize, minSize } = brand.slides;
  const found: (LevelStyle | undefined)[] = Array.from({ length: LEVELS }, (_, level) => {
    const items: { p: SlidePara; b: TextBox }[] = boxes.flatMap((b) => b.paras.filter((p) => p.level === level && p.bullet?.kind === "char" && p.kind !== "code").map((p) => ({ p, b })));
    const s = most(items, ({ p, b }) => paraStyle(p, b, brand));
    // One bold item is not the design.
    return s && { ...s, bold: false, italic: false };
  });
  const out: LevelStyle[] = [];
  for (let level = 0; level < LEVELS; level++) {
    const own = found[level];
    const above = out[level - 1];
    if (own) out.push(own);
    else if (parent && !found.some(Boolean)) out.push(parent[level]!);
    else if (above) {
      const step = above.left - (out[level - 2]?.left ?? 0);
      out.push({ ...above, size: Math.max(minSize, above.size - (level < 3 ? 2 : 0)), left: above.left + step, first: above.first + step });
    } else out.push(base({ size: bodySize, color: brand.colors.text, left: bodySize * 0.9, first: 0, bullet: { kind: "char", char: "•", color: brand.colors.accent }, before: bodySize * 0.35 }));
  }
  return out.map((s) => ({ ...s, ...(parent ? {} : { align: "left" as const }) }));
}

const fixedKey = (b: SlideBox): string => JSON.stringify([b.kind, b.role, rectKey(b), b.kind === "shape" ? [b.shape, b.fill, b.stroke, b.radius] : b.kind === "image" ? [b.mime, b.bytes.length, b.crop] : ""]);

/**
 * What the slides of a layout have in common besides text: the logo, bars and lines. These belong to
 * the layout, where a person changes them once. sx: only what lies under everything else on every
 * slide can move there, because a layout is drawn first.
 */
function fixedBoxes(slides: readonly SlideScene[], brand: Brand, dark: boolean, name: SlideLayoutName, W: number, H: number, title: Rect): (ImageBox | ShapeBox)[] {
  if (!slides.length) {
    const logo = dark ? (brand.logoOnDark ?? brand.logo) : brand.logo;
    return logo && name !== "blank" ? [logoBox(logo, W, H, title)] : [];
  }
  const out: (ImageBox | ShapeBox)[] = [];
  const once = slides.length < 2 && !["title", "section", "quote", "statement"].includes(name);
  for (const b of slides[0]!.boxes) {
    const lone = b.kind === "shape" ? b.role === "decoration" : b.kind === "image" && (b.role === "logo" || b.role === "decoration") && !b.chart;
    // On a single slide a bar might follow its content; the logo never does.
    if (!lone || (once && b.role !== "logo")) continue;
    const key = fixedKey(b);
    const everywhere = slides.every((s) => {
      const at = s.boxes.findIndex((x) => fixedKey(x) === key);
      return at >= 0 && !s.boxes.slice(0, at).some((x) => overlap(x, b) && x.role !== "decoration" && x.role !== "logo");
    });
    if (everywhere && !out.some((x) => fixedKey(x) === key)) out.push(b as ImageBox | ShapeBox);
  }
  return out;
}

/** Whether a slide's box is drawn by its layout. */
export function isFixed(b: SlideBox, layout: LayoutPlan): boolean {
  return layout.fixed.length > 0 && layout.fixed.some((f) => f.role === b.role && fixedKey(f) === fixedKey(b));
}

function logoBox(logo: BrandLogo, W: number, H: number, title: Rect): ImageBox {
  const ratio = logo.natural && logo.natural[0] > 0 && logo.natural[1] > 0 ? logo.natural[1] / logo.natural[0] : 0.3;
  let w = Math.min(logo.width, W * 0.3);
  let h = w * ratio;
  if (h > H * 0.08) {
    h = H * 0.08;
    w = h / ratio;
  }
  return { kind: "image", id: "logo", role: "logo", x: title.x + title.w - w, y: Math.max(4, (H * 0.06 - h) / 2), w, h, bytes: logo.bytes, mime: logo.mime, ...(logo.natural ? { natural: logo.natural } : {}), alt: logo.alt };
}

