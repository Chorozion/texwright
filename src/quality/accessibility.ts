/**
 * Accessibility checks on the document tree and on the laid-out text:
 *
 *   A11Y003  a heading level skipped (a third-level heading straight after a first-level one)
 *   A11Y004  no title, or no language
 *   A11Y005  a table without a header row, or bold names down its side
 *   A11Y006  a link whose text does not say where it goes ("here"), or that is a long bare address (a note)
 *   A11Y007  an empty heading
 *   A11Y008  text that refers to things by color alone, or table cells that differ only in color
 *   A11Y009  text smaller than 6.5pt on the page
 *
 * A11Y001 (alt text) and A11Y002 (contrast) are part of every check (src/lint.ts).
 * These run for the quality report only: they are advice about the document, and
 * check() and convert() would otherwise warn about every draft without a language.
 *
 * It cannot judge whether alt text is right, or whether a color carries meaning
 * that no sentence mentions; a person has to.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import { documentTitle, type Block, type Document, type Inline, type Pos, blockInlines, childBlocks, headedByRow, plainText } from "../ast.js";
import type { Diagnostics } from "../diagnostics.js";
import { place } from "./findings.js";
import type { Inspection } from "./inspect.js";

/** Text smaller than this is hard to read on paper; footnotes are set at 8pt. */
export const TINY_TEXT = 6.5;

const VAGUE = /^(?:click\s+|tap\s+|see\s+|read\s+|go\s+|look\s+)?(?:here|this|this (?:link|page|site|article|document)|link|more|read more|learn more|details|more (?:info|information|details)|website|page|source)[.!:]?$/i;
const COLOR_WORDS = "red|green|blue|yellow|orange|purple|pink|gr[ae]y|cyan|magenta";
/** "rows in red", "marked green", "the red entries": the sentence works only for a reader who sees the color. */
const BY_COLOR = new RegExp(
  `\\b(?:(?:shown|marked|highlighted|printed|set|written|drawn|colou?red|shaded|flagged|items?|entries|rows?|cells?|values?|numbers?|words?|text|lines?)\\s+(?:are\\s+|is\\s+)?in\\s+(?:${COLOR_WORDS})|(?:marked|colou?red|shaded|highlighted)\\s+(?:${COLOR_WORDS})|the\\s+(?:${COLOR_WORDS})\\s+(?:items?|entries|rows?|cells?|values?|numbers?|words?|text|lines?|ones))\\b`,
  "i",
);

export function checkAccessibility(doc: Document, diagnostics: Diagnostics, inspection?: Inspection): void {
  const file = firstPos(doc.blocks)?.file;
  if (!documentTitle(doc.meta)) {
    const h1 = doc.blocks.find((b): b is Extract<Block, { t: "Heading" }> => b.t === "Heading");
    diagnostics.add("A11Y004", "The document has no title", file ? { file } : undefined, {
      hint: `Screen readers announce the title and tabs show it: add title: ${h1 ? JSON.stringify(plainText(h1.content).trim()) : '"..."'} to the front matter (\\title in LaTeX), or pagetitle: to give it one without printing it`,
    });
  }
  if (!doc.meta.lang?.trim()) {
    diagnostics.add("A11Y004", "The document does not say what language it is in", file ? { file } : undefined, { hint: "Add lang: en (or de, fr, es ...) to the front matter; screen readers choose their voice by it" });
  }

  let colored = false;
  const byColor: { pos?: Pos; text: string }[] = [];
  let level = 0;
  const inlines = (run: Inline[], pos: Pos | undefined): void => {
    for (const i of run) {
      if (i.t === "Link") {
        const text = plainText(i.content).replace(/\s+/g, " ").trim();
        const at = i.pos ?? pos;
        const picture = i.content.some((c) => c.t === "Image");
        if (!text && !picture) diagnostics.add("A11Y006", `A link to ${brief(i.url)} has no text`, at, { hint: "Say where it goes" });
        else if (VAGUE.test(text)) diagnostics.add("A11Y006", `The link text "${text}" does not say where it goes (${brief(i.url)})`, at, { hint: "Use words that make sense on their own, such as the title of the page it opens" });
        else if (/^(?:https?:\/\/|www\.)\S{30,}$/i.test(text)) diagnostics.add("A11Y006", `A link shows its whole address (${brief(text)})`, at, { severity: "info", hint: "A screen reader spells it out; name the page and link the name" });
      } else if (i.t === "Span" && i.attr.classes?.includes("color")) colored = true;
      if (i.t === "Note") blocks(i.blocks);
      if ("content" in i && Array.isArray(i.content)) inlines(i.content as Inline[], i.pos ?? pos);
    }
  };
  const blocks = (list: Block[]): void => {
    for (const b of list) {
      const pos = "pos" in b ? b.pos : undefined;
      if (b.t === "Heading") {
        const text = plainText(b.content).trim();
        const math = b.content.some((c) => c.t === "Math" || c.t === "Image");
        if (!text && !math) diagnostics.add("A11Y007", "A heading is empty", pos, { hint: "Give it words or remove it; readers move through a document by its headings" });
        else {
          // The title counts as the level above the first heading, so a document may start at level 1 or 2.
          const allowed = level === 0 ? 2 : level + 1;
          if (b.level > allowed) {
            const line = pos?.file ? diagnostics.sourceLines(pos.file)?.[pos.line - 1] : undefined;
            const marks = "#".repeat(b.level);
            diagnostics.add("A11Y003", `Heading "${brief(text)}" is level ${b.level} but follows level ${level || "0, the title"}`, pos, {
              // LaTeX's \paragraph right under a section is a run-in heading, a habit rather than a mistake.
              ...(b.level >= 4 ? { severity: "info" as const } : {}),
              hint: `Make it level ${allowed}, or add the level between`,
              ...(line?.startsWith(`${marks} `) ? { fix: { old: `${marks} `, new: `${"#".repeat(allowed)} `, safe: false } } : {}),
            });
          }
          level = b.level;
        }
      }
      if (b.t === "Table") {
        const empty = b.head.every((r) => r.every((c) => !plainText(c.content).trim() && !c.content.some((x) => x.t === "Math" || x.t === "Image")));
        if (empty && b.body.length > 1 && !headedByRow(b)) diagnostics.add("A11Y005", `A table of ${b.body.length} rows has no header row`, pos, { hint: "Name the columns in a first row above the dashes (| Name | Date |), or make the first cell of each row bold when the names go down the side; a screen reader reads the name with each cell" });
        const same = colorOnlyCells(b);
        if (same) diagnostics.add("A11Y008", `Table cells that all read "${same}" differ only in color`, pos, { hint: "Write the state in the cell as well (yes, no, late)" });
      }
      if ((b.t === "Para" || b.t === "Plain") && b.content.length) {
        const m = BY_COLOR.exec(plainText(b.content).replace(/\s+/g, " "));
        if (m) byColor.push({ pos, text: m[0] });
      }
      for (const run of blockInlines(b)) inlines(run, pos);
      for (const kids of childBlocks(b)) blocks(kids);
    }
  };
  blocks(doc.blocks);
  // A sentence about red wine is not about color coding: only documents that do color their text are asked.
  if (colored) {
    for (const s of byColor.slice(0, 5)) diagnostics.add("A11Y008", `"${s.text}" tells things apart by color alone`, s.pos, { hint: "Add a word, a symbol or bold that shows without color" });
  }

  if (inspection) {
    const tiny = new Map<string, { size: number; line?: number; page: number; box: [number, number, number, number]; kind: string; n: number }>();
    for (const e of inspection.elements) {
      if (!e.size || e.size >= TINY_TEXT) continue;
      const key = `${e.kind}/${e.line ?? ""}`;
      const had = tiny.get(key);
      if (had) had.n++;
      else tiny.set(key, { size: e.size, line: e.line, page: e.page, box: e.box, kind: e.kind, n: 1 });
    }
    for (const t of [...tiny.values()].slice(0, 20)) {
      place(
        diagnostics.add("A11Y009", `Text on page ${t.page} is only ${t.size}pt`, t.line ? { ...(file ? { file } : {}), line: t.line, col: 1 } : undefined, { hint: `Use at least ${TINY_TEXT}pt; \\small and \\footnotesize are above that` }),
        { page: t.page, box: t.box, element: t.kind, measured: { size: t.size } },
      );
    }
  }
}

/** The text shared by three or more body cells that are told apart by their colors alone. */
function colorOnlyCells(b: Extract<Block, { t: "Table" }>): string | undefined {
  const colors = new Map<string, Set<string>>();
  const count = new Map<string, number>();
  for (const r of b.body) {
    for (const c of r) {
      const text = plainText(c.content).trim();
      const only = c.content.filter((i) => !(i.t === "Text" && !i.text.trim()) && i.t !== "SoftBreak");
      const span = only.length === 1 ? only[0]! : undefined;
      if (!text || text.length > 3 || span?.t !== "Span" || !span.attr.classes?.includes("color")) continue;
      colors.set(text, (colors.get(text) ?? new Set()).add(String(span.attr.attrs?.color)));
      count.set(text, (count.get(text) ?? 0) + 1);
    }
  }
  for (const [text, set] of colors) if (set.size > 1 && count.get(text)! >= 3) return text;
  return undefined;
}

function firstPos(list: Block[]): Pos | undefined {
  for (const b of list) if ("pos" in b && b.pos) return b.pos;
  return undefined;
}

function brief(s: string): string {
  return s.length > 48 ? `${s.slice(0, 47)}…` : s;
}
