/**
 * Colours as PowerPoint themes hold them: the brand's colours in the theme's twelve slots,
 * and the scene's colours written as references to those slots, so that a new theme
 * recolours the deck. A colour the theme doesn't hold is written as it is.
 *
 * Text and background go through a colour map (`p:clrMap`), as in PowerPoint's own files:
 * slides on a dark layout swap the two, so that text typed there later is light by itself.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import type { Brand } from "../../brand.js";
import { seriesColors } from "../../charts/colors.js";
import { el } from "../xml.js";
import { pct } from "./units.js";

export const SLOTS = ["dk1", "lt1", "dk2", "lt2", "accent1", "accent2", "accent3", "accent4", "accent5", "accent6", "hlink", "folHlink"] as const;
export type Slot = (typeof SLOTS)[number];

/** Which slot stands behind each of the four mapped names. */
export interface ColorMap {
  bg1: Slot;
  tx1: Slot;
  bg2: Slot;
  tx2: Slot;
}

export interface DeckColors {
  scheme: Record<Slot, string>;
  /** Slides on the brand's background. */
  normal: ColorMap;
  /** Slides with text and background swapped: usually title and section slides. */
  flipped: ColorMap;
  /** Brand colours that no slot holds, written as a shade of the first slot they are close to. */
  shades: Map<string, Slot[]>;
}

type Rgb = [number, number, number];

export function hex6(c: string | undefined, fallback = "#000000"): string {
  const s = (c ?? "").trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(s)) return s;
  if (/^#[0-9a-f]{3}$/.test(s)) return `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`;
  return fallback;
}

function rgb(hex: string): Rgb {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb;
}

function toHex(c: Rgb): string {
  return `#${c.map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, "0")).join("")}`;
}

/** Relative luminance, WCAG 2. */
export function luminance(hex: string): number {
  const [r, g, b] = rgb(hex).map((v) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/** Hue, saturation and lightness, each 0 to 1. */
function hsl([r, g, b]: Rgb): Rgb {
  const [x, y, z] = [r / 255, g / 255, b / 255];
  const max = Math.max(x, y, z);
  const min = Math.min(x, y, z);
  const l = (max + min) / 2;
  const d = max - min;
  if (!d) return [0, 0, l];
  const s = d / (l > 0.5 ? 2 - max - min : max + min);
  const h = max === x ? ((y - z) / d + 6) % 6 : max === y ? (z - x) / d + 2 : (x - y) / d + 4;
  return [h / 6, s, l];
}

function fromHsl([h, s, l]: Rgb): Rgb {
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const part = (t0: number): number => {
    const t = (t0 + 1) % 1;
    const v = t < 1 / 6 ? p + (q - p) * 6 * t : t < 1 / 2 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p;
    return v * 255;
  };
  return [part(h + 1 / 3), part(h), part(h - 1 / 3)];
}

/** A colour with DrawingML's satMod, lumMod and lumOff applied (fractions). */
export function shade(hex: string, satMod: number, lumMod: number, lumOff: number): string {
  const [h, s, l] = hsl(rgb(hex));
  return toHex(fromHsl([h, Math.min(1, s * satMod), Math.min(1, Math.max(0, l * lumMod + lumOff))]));
}

/**
 * `target` as a shade of `base`, or undefined when no change of saturation and lightness gets
 * within two steps of 255 of it. PowerPoint's own "lighter 40%" colours are the same two values.
 */
function shadeOf(base: string, target: string): { satMod: number; lumMod: number; lumOff: number } | undefined {
  const [, s0, l0] = hsl(rgb(base));
  const [, s1, l1] = hsl(rgb(target));
  const round = (v: number) => Math.round(v * 1000) / 1000;
  const satMod = s0 > 0 ? round(s1 / s0) : 1;
  if (satMod > 4) return undefined;
  // Lighter than the base: towards white by lumMod + lumOff, as PowerPoint does; darker: lumMod alone.
  const lumMod = l1 <= l0 ? round(l0 > 0 ? l1 / l0 : 1) : round((1 - l1) / (1 - l0));
  const lumOff = l1 <= l0 ? 0 : round(1 - lumMod);
  const got = rgb(shade(base, satMod, lumMod, lumOff));
  const want = rgb(target);
  return got.every((v, i) => Math.abs(v - want[i]!) <= 2) ? { satMod, lumMod, lumOff } : undefined;
}

/** The brand's colours in a theme's slots. */
export function deckColors(brand: Brand): DeckColors {
  const c = Object.fromEntries(Object.entries(brand.colors).map(([k, v]) => [k, Array.isArray(v) ? v.map((x) => hex6(x)) : hex6(v as string)])) as unknown as Brand["colors"];
  // Accents are the colours of charts and of what a person draws next: the chart series, with the
  // brand's accent and secondary colours among them even when the series leaves them out.
  const accents = [...new Set(c.chart)].slice(0, 6);
  for (const [want, at] of [[c.accent, 1], [c.secondary, 5]] as const) {
    if (accents.includes(want)) continue;
    if (accents.length >= 6) accents.splice(at === 1 ? 5 : accents.findLastIndex((x) => x !== c.accent), 1);
    accents.splice(at, 0, want);
  }
  for (let i = 0; accents.length < 6; i++) accents.push(shade(accents[i % Math.max(1, accents.length)] ?? c.primary, 1, 0.75, 0));
  const dark = luminance(c.background) < luminance(c.text);
  const scheme: Record<Slot, string> = {
    // The dark pair is dark and the light pair light, whichever way round the brand uses them.
    dk1: dark ? c.background : c.text,
    lt1: dark ? c.text : c.background,
    dk2: dark ? c.surface : c.primary,
    lt2: dark ? c.primary : c.surface,
    accent1: accents[0]!,
    accent2: accents[1]!,
    accent3: accents[2]!,
    accent4: accents[3]!,
    accent5: accents[4]!,
    accent6: accents[5]!,
    hlink: c.link,
    folHlink: c.secondary,
  };
  const normal: ColorMap = dark ? { bg1: "dk1", tx1: "lt1", bg2: "dk2", tx2: "lt2" } : { bg1: "lt1", tx1: "dk1", bg2: "lt2", tx2: "dk2" };
  const flipped: ColorMap = { bg1: normal.tx2, tx1: normal.bg1, bg2: normal.tx1, tx2: normal.bg2 };
  const shades = new Map<string, Slot[]>([
    [c.muted, [normal.tx1, normal.tx2]],
    [c.rule, [normal.bg2, normal.bg1, normal.tx1]],
    [c.onPrimary, [normal.bg1, normal.tx1]],
    [c.surface, [normal.bg1]],
  ]);
  // Charts move the lightness of some series colors to tell them apart; those stay tied to their accent.
  if (c.chart.length) seriesColors(c.chart, 12).forEach((x, i) => {
    const at = accents.indexOf(c.chart[i % c.chart.length]!);
    if (at >= 0 && !shades.has(x)) shades.set(x, [`accent${at + 1}` as Slot]);
  });
  return { scheme, normal, flipped, shades };
}

/** Which way round a slide with this background takes its text. */
export function mapFor(colors: DeckColors, background: string): ColorMap {
  const bg = hex6(background, colors.scheme[colors.normal.bg1]);
  const plain = contrast(bg, colors.scheme[colors.normal.tx1]);
  const swapped = contrast(bg, colors.scheme[colors.flipped.tx1]);
  return swapped > plain ? colors.flipped : colors.normal;
}

/** A colour element: a theme reference when the theme has the colour, else its value. */
export function color(colors: DeckColors, map: ColorMap, hex: string): string {
  const want = hex6(hex);
  const name = (slot: Slot): string => (["tx1", "bg1", "tx2", "bg2"] as const).find((n) => map[n] === slot) ?? slot;
  for (const slot of [map.tx1, map.bg1, map.tx2, map.bg2, ...SLOTS]) if (colors.scheme[slot] === want) return el("a:schemeClr", { val: name(slot) });
  for (const slot of colors.shades.get(want) ?? []) {
    const s = shadeOf(colors.scheme[slot], want);
    if (!s) continue;
    return el(
      "a:schemeClr",
      { val: name(slot) },
      s.satMod !== 1 && el("a:satMod", { val: pct(s.satMod) }),
      s.lumMod !== 1 && el("a:lumMod", { val: pct(s.lumMod) }),
      s.lumOff !== 0 && el("a:lumOff", { val: pct(s.lumOff) }),
    );
  }
  return el("a:srgbClr", { val: want.slice(1).toUpperCase() });
}

export function solidFill(colors: DeckColors, map: ColorMap, hex: string): string {
  return el("a:solidFill", null, color(colors, map, hex));
}
