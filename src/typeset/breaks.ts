/**
 * Where text with no spaces may break when nothing else fits: after the
 * separators of a web address, file path or identifier, inside a hash, and
 * as a last resort between any two letters. Breaks are zero-width spaces,
 * which the text shaper turns into break opportunities and which leave
 * nothing in the output. Numbers, dates and formulas are never offered a break.
 *
 * It only offers breaks; the line breaker decides, and callers ask for the
 * next level only when the one before still sticks out.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import type { Inline } from "../ast.js";
import type { HNode, Penalty } from "../layout/types.js";
import { INF_PENALTY } from "../layout/types.js";

/** How far content may be broken: 0 at spaces, 1 also after / and +, 2 inside long tokens, 3 between any letters. */
export type BreakLevel = 0 | 1 | 2 | 3;

const ZWSP = "\u200b";
/** Tokens shorter than this are words, not addresses or identifiers. */
const LONG_TOKEN = 12;
/** A piece without separators longer than this (a hash, a key) may break every GROUP characters. */
const LONG_PIECE = 20;
const GROUP = 8;
/** Letters alone this long are not a word of any language we could hyphenate. */
const LONG_WORD = 40;

/** "Markdown/LaTeX" and "Pandoc+LaTeX" break after the / or +, but 1/2 and 12/31/2026 do not. */
function slashBreaks(text: string): string {
  return text.replace(/([/+])(?=[^\s/+])/g, (m, _s, at: number) => (/\d/.test(text[at - 1] ?? "") && /\d/.test(text[at + 1] ?? "") ? m : `${m}${ZWSP}`));
}

/** One token (no white space in it) with breaks where a careful person would put them. */
function tokenBreaks(token: string): string {
  const chars = Array.from(token);
  if (chars.length < LONG_TOKEN || !/[\p{L}\p{N}]/u.test(token)) return slashBreaks(token);
  // A number, date or range is one piece however long it is.
  if (/^[\p{Sc}(<>~±+−-]*\d[\d.,:/×x%–−-]*[)%]?[.,;:]?$/u.test(token) && !/\d{20}/.test(token)) return token;
  const pieces: string[] = [];
  let piece = "";
  for (let k = 0; k < chars.length; k++) {
    const c = chars[k]!;
    const next = chars[k + 1];
    piece += c;
    if (next === undefined) break;
    const digits = /\d/.test(chars[k - 1] ?? "") && /\d/.test(next);
    const separator = /[/\\._=&?:;,@#|~+-]/.test(c) && !/[/\\._=&?:;,@#|~+-]/.test(next) && !(digits && /[.,:/-]/.test(c));
    const camel = chars.length >= 16 && /\p{Ll}/u.test(c) && /\p{Lu}/u.test(next);
    // Never a stub of one or two characters at either end.
    if ((separator || camel) && Array.from(piece).length >= 3 && chars.length - k - 1 >= 3) {
      pieces.push(piece);
      piece = "";
    }
  }
  if (piece) pieces.push(piece);
  return pieces.map(groupPiece).join(ZWSP);
}

function groupPiece(p: string): string {
  const chars = Array.from(p);
  if (chars.length <= LONG_PIECE || (/^[\p{L}'’-]+$/u.test(p) && chars.length <= LONG_WORD && !/^[0-9a-f]+$/i.test(p))) return p;
  let out = "";
  for (let k = 0; k < chars.length; k++) {
    if (k && k % GROUP === 0 && chars.length - k >= 4) out += ZWSP;
    out += chars[k];
  }
  return out;
}

/** Text with break opportunities added up to `level`. */
export function breakableText(text: string, level: BreakLevel): string {
  if (level === 0) return text;
  if (level === 1) return slashBreaks(text);
  return text.replace(/[^\s\u00a0\u200b]+/gu, (token) => {
    if (level === 2) return tokenBreaks(token);
    // Clusters of a letter and its marks stay whole.
    return (token.match(/\P{M}\p{M}*/gu) ?? [token]).join(ZWSP);
  });
}

/** Inline content with break opportunities added up to `level`. Code and links take part from level 2. */
export function breakable(content: Inline[], level: BreakLevel): Inline[] {
  if (level === 0) return content;
  return content.map((i): Inline => {
    if (i.t === "Text") return { ...i, text: breakableText(i.text, level) };
    if (i.t === "Code") return level >= 2 ? { ...i, text: breakableText(i.text, level) } : i;
    if (i.t === "Link" && level < 2) return i;
    if ("content" in i && Array.isArray(i.content)) return { ...i, content: breakable(i.content, level) } as Inline;
    return i;
  });
}

/** The list with no break left inside a number or date: 2026-01-15, 10-12, 555-0123. */
export function keepNumbersWhole(list: HNode[]): HNode[] {
  let out = list;
  for (let k = 1; k + 1 < list.length; k++) {
    const n = list[k]!;
    if (n.t !== "penalty" || !n.flagged || n.penalty >= INF_PENALTY) continue;
    const before = list[k - 1]!;
    const after = list[k + 1]!;
    if (before.t !== "glyphs" || after.t !== "glyphs") continue;
    // The run before ends with the dash itself.
    if (!/\d[-‐‑‒–−]$/.test(before.text.join("")) || !/^\d/.test(after.text.join(""))) continue;
    if (out === list) out = list.slice();
    // A new node: shaped text is shared with the cache.
    out[k] = { ...(n as Penalty), penalty: INF_PENALTY };
  }
  return out;
}
