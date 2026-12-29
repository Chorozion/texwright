/**
 * The document quality report: every finding from the parser, the layout,
 * the drawn pages and the accessibility checks in one versioned JSON shape,
 * with a score whose arithmetic is in the report itself.
 *
 * Score. Start at 100. For each code found, take the points of its severity
 * once, plus the smaller amount for each further finding of that code, up to
 * the cap (SCORING). Repaired findings cost nothing. Not below 0.
 *
 * Pass. draft: no errors. standard: no errors and at least 80 points.
 * strict: no errors and no warnings.
 *
 * This file only sorts, counts and adds up; quality() in src/index.ts runs
 * the checks. A high score means no problem was found, not that the document
 * is true or well written.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import { documentTitle, type Block, type Document, type Inline, childBlocks, plainText } from "../ast.js";
import { allInlines } from "../transform/numbering.js";
import type { Severity } from "../diagnostics.js";
import type { Finding } from "./findings.js";
import type { Bounds, PlacedElement } from "./inspect.js";
import type { VisualResult } from "./visual.js";

/** Raised when a field changes meaning or goes away; new fields alone do not raise it. */
export const QUALITY_VERSION = 1;

export const SECTIONS = ["structure", "references", "math", "layout", "typography", "tables", "images", "accessibility"] as const;
export type SectionName = (typeof SECTIONS)[number];

export type Strictness = "draft" | "standard" | "strict";
export const STANDARD_SCORE = 80;

/** Points taken: for the first finding of a code, for each further one, and at most. */
export const SCORING: Record<Severity, { first: number; further: number; cap: number }> = {
  error: { first: 15, further: 5, cap: 40 },
  warning: { first: 5, further: 1, cap: 12 },
  info: { first: 1, further: 0, cap: 1 },
};

/** repaired: the layout already put it right. fixable: `fix` holds the edit. manual: a person (or an agent) has to look. */
export type FindingStatus = "repaired" | "fixable" | "manual";

export interface ReportFinding extends Finding {
  id: number;
  section: SectionName;
  status: FindingStatus;
}

export interface Deduction {
  code: string;
  severity: Severity;
  count: number;
  points: number;
}

export interface ReportPage {
  /** Page number, or slide number for a deck. */
  page: number;
  width: number;
  height: number;
  /** Share of the text area's height used, 0 to 1, when the page was drawn and looked at. */
  filled?: number;
  /** Ids of the findings on it. */
  findings: number[];
}

export interface QualityReport {
  version: typeof QUALITY_VERSION;
  kind: "pages" | "slides";
  file?: string;
  strictness: Strictness;
  pass: boolean;
  score: number;
  scoring: { start: 100; rules: typeof SCORING; standardScore: number; deductions: Deduction[] };
  counts: { errors: number; warnings: number; infos: number; repaired: number; fixable: number; manual: number };
  sections: Record<SectionName, { ok: boolean; findings: number[]; measurements: Record<string, number | string | boolean> }>;
  pages: ReportPage[];
  findings: ReportFinding[];
  /** What was looked at: a document that could not be laid out has no page checks. */
  checks: { layout: boolean; visual: { dpi: number; pages: number } | false };
}

const PREFIX: [RegExp, SectionName][] = [
  [/^(REF|CITE)/, "references"],
  [/^MATH|^MD002/, "math"],
  [/^TBL|^A11Y005/, "tables"],
  [/^(IMG|SVG|DIAG|TIKZ|PST|A11Y001)/, "images"],
  [/^A11Y/, "accessibility"],
  [/^(FONT|VIS004|VIS005|LAY005|SLD003|SLD005)/, "typography"],
  [/^(LAY|VIS|PDF|SLD|PREV|OFF|BRAND)/, "layout"],
];

function sectionOf(f: Finding): SectionName {
  if (/^LAY00[1678]$/.test(f.code) && (f.where.element === "table" || f.where.element === "cell")) return "tables";
  return PREFIX.find(([re]) => re.test(f.code))?.[1] ?? "structure";
}

/** Findings the layout repaired by their nature: the document was tightened or a slide continued. */
const REPAIRS = new Set(["LAY002", "LAY007", "SLD004", "SLD005"]);

export function deductions(findings: readonly Finding[]): Deduction[] {
  const by = new Map<string, Deduction>();
  for (const f of findings) {
    if (f.repaired || REPAIRS.has(f.code)) continue;
    const key = `${f.code}/${f.severity}`;
    const d = by.get(key) ?? { code: f.code, severity: f.severity, count: 0, points: 0 };
    d.count++;
    const s = SCORING[f.severity];
    d.points = Math.min(s.cap, s.first + (d.count - 1) * s.further);
    by.set(key, d);
  }
  return [...by.values()].sort((a, b) => b.points - a.points || (a.code < b.code ? -1 : 1));
}

export function scoreOf(findings: readonly Finding[]): number {
  return Math.max(0, 100 - deductions(findings).reduce((a, d) => a + d.points, 0));
}

function touches(a: Bounds, b: Bounds): boolean {
  return a[0] < b[0] + b[2] && b[0] < a[0] + a[2] && a[1] < b[1] + b[3] && b[1] < a[1] + a[3];
}

/** Pixel findings without those the layout already reported at the same place: one problem, one deduction. */
export function withoutEchoes(visual: readonly Finding[], layout: readonly Finding[]): Finding[] {
  const known = layout.filter((f) => !f.repaired && /^(LAY00[168]|FONT001|SLD00[12])$/.test(f.code));
  return visual.filter((v) => {
    if (v.code === "VIS004") return !known.some((k) => k.code === "FONT001");
    if (v.code !== "VIS001" && v.code !== "VIS003") return true;
    return !known.some((k) => k.where.page === v.where.page && (!k.where.box || !v.where.box || touches(k.where.box, v.where.box)));
  });
}

export interface ReportInput {
  doc: Document;
  kind: "pages" | "slides";
  file?: string;
  strictness: Strictness;
  findings: readonly Finding[];
  pages: { page: number; width: number; height: number }[];
  elements: readonly PlacedElement[];
  sizes?: ReadonlyMap<number, number>;
  visual?: VisualResult;
  laidOut: boolean;
  labels: number;
  bibliography: number;
}

export function buildReport(r: ReportInput): QualityReport {
  const findings: ReportFinding[] = r.findings.map((f, k) => {
    const repaired = !!f.repaired || REPAIRS.has(f.code);
    return { id: k + 1, section: sectionOf(f), status: repaired ? "repaired" : f.fix ? "fixable" : "manual", ...f, ...(repaired ? { repaired: true } : {}) };
  });
  const open = findings.filter((f) => f.status !== "repaired");
  const n = (s: Severity) => open.filter((f) => f.severity === s).length;
  const counts = { errors: n("error"), warnings: n("warning"), infos: n("info"), repaired: findings.length - open.length, fixable: open.filter((f) => f.status === "fixable").length, manual: open.filter((f) => f.status === "manual").length };
  const lost = deductions(findings);
  const score = scoreOf(findings);
  // Something past the paper's edge is lost to the reader: only a draft may pass with that.
  const cut = open.some((f) => f.severity !== "info" && Number(f.measured?.cutOff) > 0);
  const pass = counts.errors === 0 && r.laidOut && (r.strictness === "draft" || !cut) && (r.strictness === "draft" || (r.strictness === "standard" ? score >= STANDARD_SCORE : counts.warnings === 0));
  const m = measure(r);
  const sections = Object.fromEntries(
    SECTIONS.map((name) => {
      const own = findings.filter((f) => f.section === name);
      return [name, { ok: !own.some((f) => f.status !== "repaired" && f.severity !== "info"), findings: own.map((f) => f.id), measurements: m[name] }];
    }),
  ) as QualityReport["sections"];
  const looked = new Map((r.visual?.pages ?? []).map((p) => [p.page, p]));
  return {
    version: QUALITY_VERSION,
    kind: r.kind,
    ...(r.file ? { file: r.file } : {}),
    strictness: r.strictness,
    pass,
    score,
    scoring: { start: 100, rules: SCORING, standardScore: STANDARD_SCORE, deductions: lost },
    counts,
    sections,
    pages: r.pages.map((p) => ({ ...p, ...(looked.has(p.page) ? { filled: looked.get(p.page)!.filled } : {}), findings: findings.filter((f) => (f.where.page ?? f.where.slide) === p.page).map((f) => f.id) })),
    findings,
    checks: { layout: r.laidOut, visual: r.visual ? { dpi: r.visual.dpi, pages: r.visual.pages.length } : false },
  };
}

function measure(r: ReportInput): Record<SectionName, Record<string, number | string | boolean>> {
  const { doc } = r;
  const blocks = new Map<string, number>();
  let deepest = 0;
  let words = 0;
  let widest = 0;
  let longest = 0;
  let headed = 0;
  let displaysNumbered = 0;
  const visit = (list: readonly Block[]) => {
    for (const b of list) {
      blocks.set(b.t, (blocks.get(b.t) ?? 0) + 1);
      if (b.t === "Heading") deepest = Math.max(deepest, b.level);
      if (b.t === "MathBlock" && (b.number || b.lineNumbers?.some(Boolean))) displaysNumbered++;
      if (b.t === "Para" || b.t === "Plain" || b.t === "Heading") words += plainText(b.content).split(/\s+/).filter(Boolean).length;
      if (b.t === "Table") {
        widest = Math.max(widest, b.align.length);
        longest = Math.max(longest, b.head.length + b.body.length);
        if (b.head.some((row) => row.some((c) => plainText(c.content).trim() || c.content.length))) headed++;
      }
      for (const kids of childBlocks(b)) visit(kids);
    }
  };
  visit(doc.blocks);
  const inl = new Map<string, number>();
  let alt = 0;
  allInlines(doc, (i: Inline) => {
    inl.set(i.t, (inl.get(i.t) ?? 0) + 1);
    if (i.t === "Image" && plainText(i.alt).trim()) alt++;
  });
  const B = (t: string) => blocks.get(t) ?? 0;
  const I = (t: string) => inl.get(t) ?? 0;
  const sizes = [...(r.sizes ?? [])].sort((a, b) => b[1] - a[1]);
  const smallestOf = (kind: string) => Math.min(...r.elements.filter((e) => e.kind === kind && e.size).map((e) => e.size!));
  const cell = smallestOf("cell");
  const filled = r.visual?.pages ?? [];
  const title = !!documentTitle(doc.meta);
  const count = (code: RegExp) => r.findings.filter((f) => code.test(f.code)).length;
  return {
    structure: { headings: B("Heading"), deepestLevel: deepest, words, title, contents: !!doc.meta.toc },
    references: { labels: r.labels, references: I("Ref"), citations: I("Cite"), bibliographyEntries: r.bibliography, links: I("Link"), footnotes: I("Note") },
    math: { inline: I("Math"), displayed: B("MathBlock"), numbered: displaysNumbered },
    layout: { pages: r.pages.length, overflows: count(/^LAY00[16]$/), overlaps: count(/^LAY008$/), repairs: count(/^LAY007$/), ...(filled.length ? { averageFill: Math.round((filled.reduce((a, p) => a + p.filled, 0) / filled.length) * 100) / 100 } : {}) },
    typography: { ...(sizes.length ? { bodySize: sizes[0]![0], smallestSize: Math.min(...sizes.map((s) => s[0])), sizes: sizes.length } : {}), unreadable: count(/^VIS005$/), missingCharacters: count(/^(FONT001|VIS004)$/) },
    tables: { tables: B("Table"), withHeader: headed, mostColumns: widest, mostRows: longest, ...(Number.isFinite(cell) ? { smallestText: cell } : {}) },
    images: { images: I("Image"), withAlt: alt, figures: B("Figure") },
    accessibility: { title, language: doc.meta.lang ?? "", imagesWithoutAlt: count(/^A11Y001$/), headingSkips: count(/^A11Y003$/), tablesWithoutHeader: count(/^A11Y005$/), vagueLinks: count(/^A11Y006$/) },
  };
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

/** The report for people: a verdict, what cost points, and the findings page by page. */
export function formatReport(r: QualityReport, name = r.file ?? "document"): string {
  const out: string[] = [];
  const c = r.counts;
  out.push(`${name}: ${r.pass ? "pass" : "fail"} (${r.strictness}), score ${r.score}/100, ${r.pages.length} ${r.kind === "slides" ? "slide" : "page"}${r.pages.length === 1 ? "" : "s"}`);
  out.push(`${plural(c.errors, "error")}, ${plural(c.warnings, "warning")}, ${plural(c.infos, "note")}; ${c.repaired} repaired by the layout, ${c.fixable} with a fix, ${c.manual} to look at`);
  if (r.scoring.deductions.length) out.push(`points lost: ${r.scoring.deductions.map((d) => `${d.code} -${d.points}${d.count > 1 ? ` (${d.count}x)` : ""}`).join(", ")}`);
  const line = (f: ReportFinding) => {
    const w = f.where;
    const at = [w.line ? `line ${w.line}` : "", w.box ? `at ${w.box[0]},${w.box[1]} ${w.box[2]}x${w.box[3]}pt` : ""].filter(Boolean).join(", ");
    return `  ${f.status === "repaired" ? "repaired" : f.severity} ${f.code} ${f.message ?? ""}${at ? ` [${at}]` : ""}${f.status !== "repaired" && f.hint ? `\n    ${f.hint}` : ""}${f.fix ? `\n    fix: "${f.fix.old}" -> "${f.fix.new}"` : ""}`;
  };
  const loose = r.findings.filter((f) => f.where.page === undefined && f.where.slide === undefined);
  if (loose.length) out.push("document", ...loose.map(line));
  for (const p of r.pages) {
    const own = p.findings.map((id) => r.findings[id - 1]!);
    if (own.length) out.push(`${r.kind === "slides" ? "slide" : "page"} ${p.page}`, ...own.map(line));
  }
  if (!r.checks.layout) out.push("The pages could not be laid out, so nothing on them was checked.");
  return out.join("\n");
}
