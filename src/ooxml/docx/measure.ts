/**
 * Rough text widths, for column widths and the places of tabs. Word measures the text again when
 * it lays the page out; these only have to be near, and the same on every machine, so they come
 * from a small table for a common sans-serif face and not from installed fonts.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

/** Widths in thousandths of an em, by group of characters. */
const GROUPS: [string, number][] = [
  ["ijl|'", 245],
  [" .,:;!`ftrI()[]{}/\\-", 325],
  ["Jcskvxyzaeg?_\"", 505],
  ["bdhnopqu0123456789$#*L", 575],
  ["ABCEFKPRSTVXYZ<>+=~^&", 625],
  ["DGHNOQUw", 725],
  ["Mm%@W", 890],
];
const WIDTH = new Map<string, number>(GROUPS.flatMap(([cs, w]) => [...cs].map((c): [string, number] => [c, w])));

/** Width of a line of text in points. */
export function textWidth(s: string, size: number, bold = false): number {
  let w = 0;
  for (const c of s) {
    const known = WIDTH.get(c);
    if (known !== undefined) w += known;
    else {
      const cp = c.codePointAt(0)!;
      // Marks and zero-width characters take no room; Chinese, Japanese, Korean and emoji take a full em.
      if (/^[\p{M}\u200b-\u200f\u2060\ufeff]$/u.test(c)) continue;
      w += (cp >= 0x1100 && cp <= 0x115f) || (cp >= 0x2e80 && cp <= 0xd7a3) || (cp >= 0xf900 && cp <= 0xfaff) || (cp >= 0xff00 && cp <= 0xff60) || cp >= 0x1f000 ? 1000 : 580;
    }
  }
  return (w * size * (bold ? 1.07 : 1)) / 1000;
}

/** The widest line and the widest unbreakable word of a text, in points. */
export function extent(text: string, size: number, bold = false): { line: number; word: number } {
  let line = 0;
  let word = 0;
  for (const l of text.split("\n")) {
    line = Math.max(line, textWidth(l, size, bold));
    for (const w of l.split(/[\s\u200b-]+|(?<=[\u2e80-\u9fff\uac00-\ud7a3])/)) word = Math.max(word, textWidth(w, size, bold));
  }
  return { line, word };
}

/**
 * Column widths for a table: each column's widest line when they fit, else its widest word first
 * and the rest shared by how much more each would like, as a browser does.
 */
export function shareWidths(cols: { line: number; word: number }[], available: number): { widths: number[]; fits: boolean } {
  const total = cols.reduce((a, c) => a + c.line, 0);
  if (total <= available) return { widths: cols.map((c) => c.line), fits: true };
  // A very long word gives way: Word breaks it when it must.
  const cap = Math.max(available * 0.5, available / cols.length);
  let floor = cols.map((c) => Math.min(c.word, c.line, cap));
  const least = floor.reduce((a, w) => a + w, 0);
  if (least >= available) {
    floor = floor.map((w) => (w * available) / least);
    return { widths: floor, fits: false };
  }
  const want = cols.map((c, i) => c.line - floor[i]!);
  const sum = want.reduce((a, w) => a + w, 0);
  return { widths: floor.map((w, i) => w + ((available - least) * want[i]!) / sum), fits: false };
}
