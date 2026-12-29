/**
 * Repair in one call: check a document, apply every safe fix until nothing more applies (taking
 * back any round that makes it worse), render it when it is clean, and say in a few lines what
 * was fixed, what is left (with the fixes that need a look), and where things landed.
 *
 * A PDF is then looked at as well (quality() in index.ts: layout, drawn pages, accessibility). When
 * something still sticks out, wider text areas are tried where the document sets no margins, and one
 * is kept only when the report comes out better; the words are never changed for the layout's sake.
 *
 * The steps run through a caller's runner, so the command line can run them in-process and the
 * MCP server in its isolated workers with a time limit.
 */

import { relative } from "node:path";
import { realPath } from "./util/paths.js";
import type { Diagnostic, Fix } from "./diagnostics.js";
import type { ConvertOptions, OutputFormat, Placement, QualityReport } from "./index.js";
import type { IsolatedRequest, IsolatedResult } from "./isolate.js";

export interface RepairReport {
  ok: boolean;
  /** The file written, when the document was clean enough to render. */
  output?: string;
  pages?: number;
  /** Safe fixes written to the files, in the order they were applied. */
  fixed: Fix[];
  /** Safe fixes taken back because the document checked worse with them, or that could not be placed. */
  unplaced: Fix[];
  /** What is left: errors and warnings after fixing (and rendering), each with its fix when one is known. */
  remaining: Diagnostic[];
  errors: number;
  warnings: number;
  /** PDF: the page each heading, figure, table and numbered equation landed on. */
  placement?: Placement[];
  /** PDF: the quality report's figures before anything was done and at the end, and each layout tried. */
  quality?: { before: QualityFigures; after: QualityFigures; rounds: RepairRound[] };
}

export interface QualityFigures {
  score: number;
  pass: boolean;
  errors: number;
  warnings: number;
  repaired: number;
  pages: number;
  /** What is left on the pages, with where it is. */
  findings: QualityReport["findings"];
}

export interface RepairRound {
  tried: string;
  score: number;
  kept: boolean;
}

/** Text areas tried when something does not fit, mildest first. */
const ROUNDS: { tried: string; suggested: NonNullable<ConvertOptions["suggested"]> }[] = [
  { tried: "margins of 0.85in", suggested: { margin: "0.85in" } },
  { tried: "margins of 0.7in", suggested: { margin: "0.7in" } },
  { tried: "margins of 0.7in and 9.5pt text", suggested: { margin: "0.7in", fontSize: 9.5 } },
];
/** Findings a wider text area can help with. */
const TOO_WIDE = /^(LAY00[168]|VIS00[13])$/;

function figures(q: QualityReport): QualityFigures {
  return { score: q.score, pass: q.pass, errors: q.counts.errors, warnings: q.counts.warnings, repaired: q.counts.repaired, pages: q.pages.length, findings: q.findings.filter((f) => f.status !== "repaired" && (f.where.page !== undefined || /^(LAY|VIS)/.test(f.code))) };
}

/** Better: no more errors or warnings than before, and a higher score. */
function better(a: QualityReport, b: QualityReport): boolean {
  return a.score > b.score && a.counts.errors <= b.counts.errors && a.counts.warnings <= b.counts.warnings;
}

export type Runner = (req: IsolatedRequest) => Promise<IsolatedResult>;

/**
 * Fix `opts.input` in place, then render it to `output` (format `to`) unless errors remain.
 * `strict` makes warnings stop the render too.
 */
export async function repairDocument(run: Runner, opts: Omit<ConvertOptions, "to" | "output">, to: OutputFormat, output: string): Promise<RepairReport> {
  const look = async (suggested?: ConvertOptions["suggested"]): Promise<QualityReport | undefined> => (to === "pdf" ? (await run({ op: "quality", options: { ...opts, to: "pdf", ...(suggested ? { suggested } : {}) } })).quality : undefined);
  const before = await look();
  const fixed = await run({ op: "fix", options: { ...opts, to: "html" } });
  const report: RepairReport = { ok: fixed.ok, fixed: fixed.applied ?? [], unplaced: fixed.skipped ?? [], remaining: problems(fixed.diagnostics), errors: 0, warnings: 0 };
  if (fixed.ok) {
    let best = fixed.applied?.length ? await look() : before;
    let suggested: ConvertOptions["suggested"];
    if (before && best) {
      const rounds: RepairRound[] = [];
      for (const r of opts.suggested ? [] : ROUNDS) {
        if (!best.findings.some((f) => f.status !== "repaired" && TOO_WIDE.test(f.code))) break;
        const next = await look(r.suggested);
        if (!next) break;
        const kept = better(next, best);
        rounds.push({ tried: r.tried, score: next.score, kept });
        if (kept) {
          best = next;
          suggested = r.suggested;
        } else if (next.score === best.score && JSON.stringify(next.pages) === JSON.stringify(best.pages)) break; // The document sets its own margins.
      }
      report.quality = { before: figures(before), after: figures(best), rounds };
    }
    const res = await run({ op: "convert", options: { ...opts, to, output, ...(suggested ? { suggested } : {}) } });
    report.ok = res.ok;
    report.remaining = problems(res.diagnostics);
    if (res.output) report.output = res.output;
    if (res.stats?.pages) report.pages = res.stats.pages;
    if (res.placement) report.placement = res.placement;
  }
  report.errors = report.remaining.filter((d) => d.severity === "error").length;
  report.warnings = report.remaining.filter((d) => d.severity === "warning").length;
  return report;
}

/** Errors and warnings; notes (info) are left out of a repair summary. */
function problems(ds: readonly Diagnostic[]): Diagnostic[] {
  return ds.filter((d) => d.severity !== "info");
}

/** Text shortened to `n` characters, line ends shown as \n so each item stays on one line. */
function clip(s: string, n = 60): string {
  const t = s.replace(/\r?\n/g, "\\n");
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
}

/**
 * The report as short lines, for agents that pay per token: one per fix made ("fixed"), one per
 * problem left ("left", with its fix and whether it is safe), a status line, and where things
 * landed, page by page. Past `budget` characters the rest is counted, not listed.
 */
export function formatRepair(r: RepairReport, input: string, budget = 4000): string {
  const name = (f: string | undefined): string => {
    if (!f) return input;
    try {
      return relative(realPath(process.cwd()), realPath(f)) || f;
    } catch {
      return relative(process.cwd(), f) || f;
    }
  };
  const lines: string[] = [];
  let used = 0;
  let dropped = 0;
  const push = (line: string) => {
    if (used + line.length + 1 > budget) {
      dropped++;
      return;
    }
    lines.push(line);
    used += line.length + 1;
  };
  for (const f of r.fixed) push(`fixed ${name(f.file)}:${f.line}:${f.col} "${clip(f.old)}" -> "${clip(f.new)}"`);
  for (const d of r.remaining) {
    const parts = [`left ${name(d.file)}${d.line ? `:${d.line}:${d.col ?? 1}` : ""} ${d.severity === "error" ? "E" : "W"} ${d.code} ${d.message}`];
    if (d.hint) parts.push(d.hint);
    if (d.fix) parts.push(`fix "${clip(d.fix.old)}" -> "${clip(d.fix.new)}"${d.fix.safe ? " safe" : " (check, then apply)"}`);
    push(parts.join(" | "));
  }
  const counts = `${r.fixed.length} fixed, ${r.errors} error${r.errors === 1 ? "" : "s"} and ${r.warnings} warning${r.warnings === 1 ? "" : "s"} left`;
  const status = r.output ? `ok ${name(r.output)}${r.pages ? ` (${r.pages} page${r.pages === 1 ? "" : "s"})` : ""}: ${counts}` : `not rendered: ${counts}`;
  const tail: string[] = [];
  if (r.quality) {
    const { before, after, rounds } = r.quality;
    const kept = rounds.filter((x) => x.kept).at(-1);
    tail.push(`  quality ${before.score === after.score ? after.score : `${before.score} -> ${after.score}`}/100${after.repaired ? `, ${after.repaired} layout repair${after.repaired === 1 ? "" : "s"}` : ""}${kept ? `, set with ${kept.tried}` : ""}`);
    const left = new Set(r.remaining.map((d) => `${d.code}${d.message}`));
    for (const f of after.findings) if (f.severity !== "info" && !left.has(`${f.code}${f.message}`)) tail.push(`  look: ${f.code} ${clip(f.message ?? "", 160)}`);
  }
  if (r.placement?.length) {
    const byPage = new Map<number, string[]>();
    for (const it of r.placement) {
      const label = it.kind === "heading" ? `${it.number ? `${it.number} ` : ""}${it.text ?? ""}`.trim() : it.kind === "equation" ? `(${it.number ?? "?"})` : `${it.kind[0]!.toUpperCase()}${it.kind.slice(1)} ${it.number ?? ""}`.trim();
      if (!label) continue;
      byPage.set(it.page, [...(byPage.get(it.page) ?? []), clip(label, 40)]);
    }
    for (const [page, names] of byPage) tail.push(`  p${page}: ${names.join(", ")}`);
  }
  // The status line always shows; placement fills what budget is left.
  const out = [...lines];
  if (dropped) out.push(`... ${dropped} more not listed (texwright check ${input} --diagnostics compact lists all)`);
  out.push(status);
  let room = budget - used - status.length;
  let cut = 0;
  for (const t of tail) {
    if (t.length + 1 > room) {
      cut++;
      continue;
    }
    out.push(t);
    room -= t.length + 1;
  }
  if (cut) out.push(`  ... ${cut} more page${cut === 1 ? "" : "s"}`);
  return out.join("\n");
}
