/**
 * How a chart writes its numbers: axis ticks, value labels and the figures in the alternative text.
 *
 * Reads the part of Excel's number-format codes charts use (0.0, #,##0, 0%, $#,##0, 0.0,,"M",
 * separate forms for negative numbers and zero) and turns the other spellings models know
 * (percent, currency, d3 and Python formats) into them, because Office files keep the Excel code.
 * It does not do dates, fractions or conditions; a code with those is written as a plain number.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

const MINUS = "−";

/** A spelling of a number format as an Excel code, or undefined when it is none we know. */
export function formatCode(written: string): string | undefined {
  const s = written.trim();
  if (!s || s.length > 60) return undefined;
  const word = s.toLowerCase().replace(/[\s_-]/g, "");
  const words: Record<string, string> = { percent: "0%", percentage: "0%", "%": "0%", pct: "0%", currency: "$#,##0", dollar: "$#,##0", dollars: "$#,##0", usd: "$#,##0", $: "$#,##0", euro: "€#,##0", eur: "€#,##0", "€": "€#,##0", "£": "£#,##0", gbp: "£#,##0", number: "#,##0", integer: "#,##0", int: "#,##0", comma: "#,##0", ",": "#,##0", decimal: "0.0", general: "General", auto: "General", plain: "0" };
  if (Object.hasOwn(words, word)) return words[word];
  // d3 and Python: $,.2f  .1%  ,d  {:,.0f}
  const d3 = /^(?:\{:)?([$€£])?(,)?(?:\.(\d))?([fd%])?\}?$/.exec(s);
  if (d3 && (d3[2] || d3[3] || d3[4])) {
    const frac = Number(d3[3] ?? 0);
    return `${d3[1] ?? ""}${d3[2] ? "#,##0" : "0"}${frac ? `.${"0".repeat(frac)}` : ""}${d3[4] === "%" ? "%" : ""}`;
  }
  if (!/[0#]/.test(s.replace(/"[^"]*"|\\./g, ""))) return undefined;
  // Letters outside quotes are date codes or a unit written without its quotes: "0.0M", "0 kg".
  if (/^[^"\\;]*$/.test(s)) {
    const m = /^([^0#A-Za-z]*)([0#,.]*[0#],*)(E\+0+)?\s*(.*)$/.exec(s);
    if (!m) return undefined;
    const tail = m[4];
    if (tail && !/^[%‰]$/.test(tail)) return `${m[1]}${m[2]}${m[3] ?? ""}"${/\d\s|[0#]\s/.test(s) ? " " : ""}${tail}"`;
  }
  return s;
}

interface Section {
  pre: string;
  post: string;
  min: number;
  max: number;
  int: number;
  group: boolean;
  /** Divide by this power of 1000. */
  thousands: number;
  percent: boolean;
  exp: boolean;
}

function section(code: string): Section | undefined {
  const s: Section = { pre: "", post: "", min: 0, max: 0, int: 0, group: false, thousands: 0, percent: false, exp: false };
  let digits = "";
  for (let i = 0; i < code.length; i++) {
    const c = code[i];
    let lit = "";
    if (c === '"') {
      const e = code.indexOf('"', i + 1);
      lit = code.slice(i + 1, e < 0 ? undefined : e);
      i = e < 0 ? code.length : e;
    } else if (c === "\\") lit = code[++i] ?? "";
    else if (c === "_") {
      i++;
      lit = " ";
    } else if (c === "*") i++;
    else if (c === "[") {
      // [Red], [$€-407]: only a currency sign has something to print.
      const e = code.indexOf("]", i);
      if (e < 0) return undefined;
      lit = /^\[\$([^-\]]*)/.exec(code.slice(i, e))?.[1] ?? "";
      i = e;
    } else if (/[0#?]/.test(c) || ((c === "." || c === ",") && !s.post)) digits += c;
    else if (c === "%") {
      s.percent = true;
      lit = "%";
    } else if (/^E[+-]0/i.test(code.slice(i))) {
      s.exp = true;
      while (/[E+\-0]/i.test(code[i + 1] ?? "")) i++;
    } else if (/[a-z@]/i.test(c)) return undefined;
    else lit = c;
    if (lit) {
      if (digits) s.post += lit;
      else s.pre += lit;
    }
  }
  if (!digits) return s.pre ? { ...s, int: -1 } : undefined;
  const scale = /,+$/.exec(digits)?.[0].length ?? 0;
  s.thousands = scale;
  const [whole, frac = ""] = digits.slice(0, digits.length - scale).split(".");
  s.group = whole.includes(",");
  s.int = (whole.match(/0/g) ?? []).length;
  s.min = (frac.match(/0/g) ?? []).length;
  s.max = frac.replace(/,/g, "").length;
  return s;
}

const group = (s: string) => s.replace(/\B(?=(\d{3})+(?!\d))/g, ",");

/** A number by an Excel code; `decimals` replaces the code's own count (axis ticks need what their step needs). */
export function writeNumber(v: number, code: string | undefined, decimals?: number): string {
  const parts = code && code !== "General" ? splitSections(code) : [];
  const pick = v < 0 && parts[1] ? 1 : v === 0 && parts[2] ? 2 : 0;
  const s = parts[pick] ? section(parts[pick]) : undefined;
  if (!s) return plainNumber(v, decimals);
  if (s.int < 0) return s.pre;
  let a = Math.abs(v) * (s.percent ? 100 : 1);
  for (let i = 0; i < s.thousands; i++) a /= 1000;
  if (!Number.isFinite(a) || a >= 1e21) return plainNumber(v, decimals);
  let text: string;
  if (s.exp) text = a.toExponential(Math.min(10, decimals ?? s.max)).replace("e+", "E+");
  else {
    const d = Math.min(12, decimals ?? s.max);
    text = a.toFixed(d);
    if (decimals === undefined && s.max > s.min) {
      const dot = text.indexOf(".");
      let e = text.length;
      while (e > dot + 1 + s.min && text[e - 1] === "0") e--;
      text = text.slice(0, e === dot + 1 ? dot : e);
    }
    const [whole, frac] = text.split(".");
    text = (s.group ? group(whole.padStart(s.int, "0")) : whole.padStart(s.int, "0")) + (frac ? `.${frac}` : "");
  }
  const negative = v < 0 && pick === 0 && Number(text.replace(/,/g, "")) !== 0;
  return `${negative ? MINUS : ""}${s.pre}${text}${s.post}`;
}

function splitSections(code: string): string[] {
  const out = [""];
  let q = false;
  for (const c of code) {
    if (c === '"') q = !q;
    if (c === ";" && !q && out.length < 4) out.push("");
    else out[out.length - 1] += c;
  }
  return out;
}

const UNITS: [number, string][] = [
  [1e12, "T"],
  [1e9, "B"],
  [1e6, "M"],
];

/** The power a set of numbers is written in: millions once they reach a million, powers of ten at the far ends. */
export interface Magnitude {
  unit: number;
  suffix: string;
  /** Written 2e18. */
  exp?: boolean;
}

export function magnitudeOf(max: number): Magnitude {
  if (max >= 1e15 || (max > 0 && max < 1e-4)) return { unit: 1, suffix: "", exp: true };
  for (const [unit, suffix] of UNITS) if (max >= unit) return { unit, suffix };
  return { unit: 1, suffix: "" };
}

/** Without a code: separators, a real minus, and the shortest form that is still exact to `decimals`. */
export function plainNumber(v: number, decimals?: number, m: Magnitude = magnitudeOf(Math.abs(v))): string {
  if (v === 0) return "0";
  if (m.exp || !Number.isFinite(v)) {
    const t = Number.isFinite(v) ? v.toExponential(Math.min(6, decimals ?? 2)) : String(v);
    return t.replace(/\.?0+e/, "e").replace("e+", "e").replace(/-/g, MINUS);
  }
  const a = Math.abs(v) / m.unit;
  const text = decimals === undefined ? a.toFixed(m.unit > 1 ? 2 : a >= 1000 ? 1 : a >= 1 ? 2 : 4).replace(/\.?0+$/, "") : a.toFixed(Math.min(12, decimals));
  const [whole, frac] = text.split(".");
  const out = group(whole) + (frac ? `.${frac}` : "") + m.suffix;
  return v < 0 && Number(text) !== 0 ? MINUS + out : out;
}

/** Decimals needed to write every value exactly, up to `cap`. */
export function decimalsIn(values: number[], cap: number): number {
  let d = 0;
  for (const v of values) while (d < cap && Math.abs(v * 10 ** d - Math.round(v * 10 ** d)) > 1e-7 * Math.max(1, Math.abs(v * 10 ** d))) d++;
  return d;
}

/** One way of writing for all of a chart's values, so labels side by side have the same decimals. */
export function valueWriter(values: number[], code: string | undefined): (v: number) => string {
  if (code && code !== "General") return (v) => writeNumber(v, code);
  let max = 0;
  for (const v of values) max = Math.max(max, Math.abs(v));
  const m = magnitudeOf(max);
  if (m.exp) return (v) => plainNumber(v, 2, m);
  if (m.unit > 1) return (v) => plainNumber(v, undefined);
  const d = decimalsIn(values, max >= 1000 ? 0 : max >= 100 ? 1 : max >= 1 ? 2 : 4);
  return (v) => plainNumber(v, d, m);
}
