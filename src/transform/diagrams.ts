/**
 * Diagrams in documents: a ```mermaid code block becomes a figure drawn by
 * texwright's own diagram engine (src/diagram). With a caption or a label,
 * ```{.mermaid #fig:flow caption="The pipeline"}, it is a numbered figure
 * that @fig:flow can refer to; without, an unnumbered one.
 *
 * A diagram that cannot be read is reported as DIAG001 at its line in the
 * document, with the hint and fix the parser gave; when nothing could be
 * drawn the source stays as a code block so the reader still sees it.
 *
 * A ```chart block (src/charts) is a figure the same way, drawn in the brand's chart colors; what is
 * wrong with it is CHART001 (something is missing from the chart) or CHART002 (read a likely way).
 * Charts, and Mermaid's pie and xychart, carry their numbers on the picture (see src/chart.ts).
 *
 * The theme comes from the diagram itself, else from the front-matter key
 * `diagram-theme` (or `mermaid-theme`): default, neutral, forest or dark.
 */

import { type Block, type Document, type Inline, walkBlocks } from "../ast.js";
import { CHART_ATTR, type ChartSpec } from "../chart.js";
import { renderChart } from "../charts/index.js";
import { renderDiagram } from "../diagram/index.js";
import { closestFix, editDistance } from "../fixes.js";
import type { Diagnostics } from "../diagnostics.js";
import { memoryContext } from "../parse/context.js";
import { parseMarkdown } from "../parse/markdown.js";

const isDiagram = (b: Block): b is Extract<Block, { t: "CodeBlock" }> =>
  b.t === "CodeBlock" && ((b.lang ?? "").toLowerCase() === "mermaid" || !!b.attr?.classes?.some((c) => c.toLowerCase() === "mermaid"));

const isChart = (b: Extract<Block, { t: "CodeBlock" }>): boolean => (b.lang ?? "").toLowerCase() === "chart" || !!b.attr?.classes?.some((c) => c.toLowerCase() === "chart");

/** A line only a chart block has: an option with its value. */
const CHART_LINE = /^\s*"?(type|kind|series|data|datasets|categories|labels|x)"?\s*:/m;

/** The first word of every Mermaid diagram type. */
const MERMAID_HEAD = /^\s*(flowchart|graph\s+(TD|TB|BT|LR|RL)|sequenceDiagram|classDiagram|stateDiagram(-v2)?|erDiagram|gantt|pie\b|timeline|xychart(-beta)?|mindmap|journey|quadrantChart)\b/;

/**
 * DIAG002: a fenced block that was meant to be drawn but is shown as code, because its
 * language is misspelt (```meraid, ```tkiz) or missing while the text is plainly Mermaid.
 * Without this the diagram silently becomes source text in the output.
 */
function misnamedFence(b: Extract<Block, { t: "CodeBlock" }>, diagnostics: Diagnostics): void {
  const lang = (b.lang ?? "").trim();
  const lower = lang.toLowerCase();
  if (lower === "tikz" || lower === "mermaid") return;
  // "dart" and "char" are as close to "chart" as a typo is, so the block has to look like one too.
  const chart = /^(charts|(bar|column|line|area|pie|donut|doughnut|scatter)-?chart|chart-?js|graph)$/.test(lower) || (lower.length > 3 && editDistance(lower, "chart", 1) <= 1);
  const near = chart && CHART_LINE.test(b.text) ? { replacement: "chart", safe: true } : lang ? closestFix(lower, ["mermaid", "tikz"], 2) : undefined;
  const looksMermaid = MERMAID_HEAD.test(b.text.split("\n").find((l) => l.trim() && !l.trim().startsWith("%%")) ?? "");
  if (near) {
    diagnostics.add("DIAG002", `Code block language "${lang}" looks like ${near.replacement}; the block was shown as code, not drawn`, b.pos, {
      hint: `Write \`\`\`${near.replacement}`,
      fix: { old: lang, new: near.replacement, safe: near.safe || looksMermaid },
    });
  } else if (looksMermaid && !lang) {
    diagnostics.add("DIAG002", "This code block holds a Mermaid diagram but has no language, so it was shown as code, not drawn", b.pos, { hint: "Write ```mermaid on the opening fence" });
  }
}

/** Caption text as inlines (Markdown and $math$ allowed). */
function captionInlines(text: string): Inline[] {
  const doc = parseMarkdown(text, memoryContext());
  const first = doc.blocks[0];
  return first && (first.t === "Para" || first.t === "Plain") ? first.content : [{ t: "Text", text }];
}

/** The figure that takes a diagram's place: walkBlocks hands out the objects its arrays hold, so the block is replaced in place. */
function becomeFigure(b: Extract<Block, { t: "CodeBlock" }>, svg: string, alt: string, given: { caption?: string; label?: string; width?: string; chart?: ChartSpec }): void {
  const { caption, label, width, chart } = given;
  const pos = b.pos;
  const image: Inline = {
    t: "Image",
    src: `data:image/svg+xml;base64,${Buffer.from(svg, "utf8").toString("base64")}`,
    alt: [{ t: "Text", text: alt }],
    ...(width ? { width } : {}),
    attr: { classes: ["tw-diagram"], ...(chart ? { attrs: { [CHART_ATTR]: JSON.stringify(chart) } } : {}) },
    ...(pos ? { pos } : {}),
  };
  const fig: Block = {
    t: "Figure",
    content: [{ t: "Plain", content: [image] }],
    ...(caption ? { caption: captionInlines(caption) } : {}),
    ...(label ? { label, id: label } : {}),
    numbered: !!(caption || label) && !b.attr?.classes?.includes("unnumbered"),
    ...(pos ? { pos } : {}),
  };
  const target = b as unknown as Record<string, unknown>;
  for (const k of Object.keys(target)) delete target[k];
  Object.assign(target, fig);
}

function chartBlock(b: Extract<Block, { t: "CodeBlock" }>, diagnostics: Diagnostics, options: { palette?: readonly string[]; theme?: string; readFile?: (path: string) => string | undefined }, file?: string): void {
  const attrs = b.attr?.attrs ?? {};
  const r = renderChart(b.text, { ...options, attrs, ...(b.attr?.classes ? { classes: b.attr.classes } : {}) });
  const body = b.text.split("\n");
  const source = diagnostics.sourceLines(b.pos?.file ?? "");
  for (const e of r.errors) {
    // In a list or a quote the block's lines are indented, so columns shift by what was taken off.
    const line = b.pos ? b.pos.line + 1 + e.line : 0;
    const shift = Math.max(0, body[e.line] ? (source?.[line - 1]?.indexOf(body[e.line]) ?? 0) : 0);
    const where = b.pos ? { ...(b.pos.file ? { file: b.pos.file } : {}), line, col: e.col + 1 + shift } : file ? { file } : undefined;
    diagnostics.add(e.severe ? "CHART001" : "CHART002", `Chart: ${e.message}`, where, { ...(e.hint ? { hint: e.hint } : {}), ...(e.fix ? { fix: { ...e.fix, safe: false } } : {}) });
  }
  if (!r.svg) return;
  const caption = attrs.caption ?? attrs.title ?? r.caption;
  const label = b.attr?.id ?? r.label;
  const width = attrs.width ?? r.width;
  becomeFigure(b, r.svg, r.alt, { ...(caption ? { caption } : {}), ...(label ? { label } : {}), ...(width ? { width } : {}), ...(r.spec ? { chart: r.spec } : {}) });
}

/** `palette` gives the brand's chart colors, asked for at the first chart; Mermaid diagrams keep their own. */
export function renderDocumentDiagrams(doc: Document, diagnostics: Diagnostics, file?: string, palette?: () => readonly string[] | undefined, readFile?: (path: string) => string | undefined): void {
  const extra = doc.meta.extra ?? {};
  const theme = [extra["diagram-theme"], extra["mermaid-theme"], extra.diagramTheme].find((v): v is string => typeof v === "string");
  walkBlocks(doc.blocks, (b) => {
    if (b.t !== "CodeBlock") return;
    if (isChart(b)) {
      const colors = palette?.();
      return chartBlock(b, diagnostics, { ...(colors ? { palette: colors } : {}), ...(theme ? { theme } : {}), ...(readFile ? { readFile } : {}) }, file);
    }
    if (!isDiagram(b)) return misnamedFence(b, diagnostics);
    const r = renderDiagram(b.text, { theme });
    const pos = b.pos;
    for (const e of r.errors) {
      // The diagram's first line is the line after the opening fence.
      const where = pos ? { ...pos, line: pos.line + 1 + e.line, col: e.col + 1 } : file ? { file } : undefined;
      diagnostics.add("DIAG001", `Diagram: ${e.message}`, where, {
        ...(e.hint ? { hint: e.hint } : {}),
        ...(e.fix ? { fix: { ...e.fix, safe: false } } : {}),
      });
    }
    if (!r.svg) return;
    const attrs = b.attr?.attrs ?? {};
    const caption = attrs.caption ?? attrs.title;
    const label = b.attr?.id;
    becomeFigure(b, r.svg, caption ?? r.title ?? `${r.kind} diagram`, { ...(caption ? { caption } : {}), ...(label ? { label } : {}), ...(attrs.width ? { width: attrs.width } : {}), ...(r.chart ? { chart: r.chart } : {}) });
  });
}
