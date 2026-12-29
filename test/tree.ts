/**
 * Comparing document trees, for the tests that go through another format and
 * back: positions out, and what two spellings of one document may differ in
 * (split text runs, blank space around a formula, a list's default start)
 * made the same. `differences` names the first places where two trees part.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */
import type { Document } from "../src/ast.js";
import { convertRawLatex } from "../src/transform/rawlatex.js";
import { memoryContext } from "../src/parse/context.js";

type Node = Record<string, unknown>;

/** A copy without positions, in one spelling. */
export function normal(value: unknown): unknown {
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    for (const v of value) {
      const n = normal(v) as Node;
      const last = out[out.length - 1] as Node | undefined;
      if (n && typeof n === "object" && n.t === "Text") {
        if (n.text === "") continue;
        if (last && last.t === "Text") {
          last.text = String(last.text) + String(n.text);
          continue;
        }
      }
      out.push(n);
    }
    return out;
  }
  if (!value || typeof value !== "object") return value;
  const v = value as Node;
  const out: Node = {};
  for (const key of Object.keys(v).sort()) {
    if (key === "pos" || v[key] === undefined) continue;
    out[key] = normal(v[key]);
  }
  // A line break inside a formula is a space, and a blank line ends it.
  if (out.t === "MathBlock") out.tex = String(out.tex).trim().replace(/\n\s*(?=\n)/g, "");
  if (out.t === "Math") out.tex = String(out.tex).replace(/\s*\n\s*/g, " ");
  if (out.t === "List" && out.ordered) {
    out.start ??= 1;
    if (out.style === "decimal") delete out.style;
    if (out.delim === ".") delete out.delim;
  }
  if (out.t === "Table") {
    if (!(out.rules as unknown[] | undefined)?.length) delete out.rules;
    if (!(out.foot as unknown[] | undefined)?.length) delete out.foot;
    if (Array.isArray(out.widths) && !out.widths.some((w) => w)) delete out.widths;
  }
  if (out.attr && !Object.keys(out.attr as Node).length) delete out.attr;
  return out;
}

type Loose = Node & { t?: string; text?: string; content?: Node[] };

const isBlankSpan = (v: Loose): boolean => v.t === "Span" && !!v.content?.length && v.content.every((n) => n.t === "Text" && !String(n.text).trim());

/**
 * The same, for a tree that came from LaTeX and is read back from Markdown:
 * what only LaTeX can say (a theorem's counter, a paragraph without its
 * indent) is left out, and a phrase dressed word by word is one phrase.
 */
export function loose(value: unknown): unknown {
  if (Array.isArray(value)) {
    const out: Loose[] = [];
    for (const v of value.map(loose) as (Loose | null)[]) {
      if (v === null) continue;
      const last = out[out.length - 1];
      if (last && v && v.t === "Text" && last.t === "Text") last.text = `${last.text}${v.text}`.replace(/ +/g, " ");
      else if (last && v && v.t === last.t && ["Span", "Underline", "SmallCaps"].includes(String(v.t)) && JSON.stringify(v.attr) === JSON.stringify(last.attr)) last.content = loose([...(last.content ?? []), ...(v.content ?? [])]) as Node[];
      else out.push(v);
    }
    return out;
  }
  if (!value || typeof value !== "object") return typeof value === "string" ? value.replace(/[ \n]+/g, " ") : value;
  const v = value as Loose;
  if (v.t === "SoftBreak") return { t: "Text", text: " " };
  if (v.t === "RawInline" && v.text === "<br>") return { t: "LineBreak" };
  if (v.t === "Span" && JSON.stringify(v.attr) === '{"classes":["noindent"]}') return null;
  const out: Loose = {};
  for (const key of Object.keys(v)) {
    if (["pos", "counter", "withinSection", "alt", "tight", "env", "id", "extra", "numberWithinFor"].includes(key) || (key === "attr" && v.t !== "Span")) continue;
    const x = loose(v[key]);
    if (!(Array.isArray(x) && !x.length)) out[key] = x;
  }
  for (const key of ["content", "caption"]) {
    const run = out[key] as Loose[] | undefined;
    if (!run?.length || v.t === "Span") continue;
    while (run.length > 1 && isBlankSpan(run[run.length - 1]!)) run.pop();
    if (run[0]!.t === "Text") run[0]!.text = run[0]!.text!.trimStart();
    const last = run[run.length - 1]!;
    if (last.t === "Text") last.text = last.text!.trimEnd();
    run.forEach((n, k) => {
      if (n.t === "Text" && run[k + 1]?.t === "LineBreak") n.text = n.text!.trimEnd();
    });
    out[key] = run.filter((n) => n.t !== "Text" || n.text);
  }
  if (typeof out.tex === "string") out.tex = out.tex.trim();
  if (v.t === "Plain" || v.t === "Para") return (out.content as Node[] | undefined)?.length ? { ...out, t: "Para" } : null;
  return out;
}

/** The tree with its raw LaTeX read, as every writer sees it; the document given is left alone. */
export function settled(doc: Document): Document {
  const copy = structuredClone(doc);
  convertRawLatex(copy, memoryContext());
  if (!Object.keys(copy.meta.macros ?? {}).length) delete copy.meta.macros;
  return copy;
}

/** Where two trees part, as "path: this | that", at most `max` of them. */
export function differences(a: unknown, b: unknown, max = 5): string[] {
  const out: string[] = [];
  const show = (v: unknown): string => {
    const s = JSON.stringify(v) ?? "nothing";
    return s.length > 160 ? `${s.slice(0, 160)}...` : s;
  };
  const walk = (x: unknown, y: unknown, path: string): void => {
    if (out.length >= max) return;
    if (Array.isArray(x) && Array.isArray(y)) {
      for (let k = 0; k < Math.max(x.length, y.length); k++) walk(x[k], y[k], `${path}[${k}]`);
    } else if (x && y && typeof x === "object" && typeof y === "object" && !Array.isArray(x) && !Array.isArray(y)) {
      if ((x as Node).t !== (y as Node).t) out.push(`${path}: ${show(x)} | ${show(y)}`);
      else for (const k of new Set([...Object.keys(x), ...Object.keys(y)])) walk((x as Node)[k], (y as Node)[k], `${path}.${k}`);
    } else if (x !== y) out.push(`${path}: ${show(x)} | ${show(y)}`);
  };
  walk(a, b, "");
  return out;
}
