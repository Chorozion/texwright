/**
 * Starter documents: complete, valid examples of each common kind, so an
 * agent fills in a structure that already works instead of inventing one.
 * They live in the package's templates/ folder; `texwright new <kind>`
 * and the MCP tool `new_document` hand them out.
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { packageRoot } from "./write/assets.js";

export interface TemplateInfo {
  kind: string;
  description: string;
  /** Other files the template refers to (written next to it). */
  assets: string[];
  /** The template's file, when it is not <kind>.md. */
  file?: string;
}

export const TEMPLATES: readonly TemplateInfo[] = [
  { kind: "paper", description: "Research paper: abstract, numbered sections, equations, theorem and proof, results table, citations", assets: ["refs.bib"] },
  { kind: "report", description: "Report: summary first, findings with a table, footnote, callout, recommendations, contents", assets: [] },
  { kind: "homework", description: "Problem set solutions: unnumbered problems, derivations, an induction proof, matrices", assets: [] },
  { kind: "notes", description: "Lecture notes: definitions, lemmas, theorems with proofs, examples, exercises", assets: [] },
  { kind: "cv", description: "One-page résumé (max-pages: 1, compact theme)", assets: [] },
  { kind: "invoice", description: "Invoice on one page: sender and number, bill-to, items across the page, totals, how to pay", assets: [] },
  { kind: "menu", description: "Restaurant menu on one page: page border, centered sections, dishes with dotted lines to their prices (elegant theme; also for a price list, a wedding or event program)", assets: [] },
  { kind: "certificate", description: "Certificate or award on one landscape page: page border, the name in large type, two lines to sign (elegant theme; also for a diploma, an invitation or a sign)", assets: [] },
  { kind: "letter", description: "Formal letter on one page: addresses, subject line, body, closing", assets: [] },
  { kind: "memo", description: "Decision memo: header table, decision needed, options table, next steps", assets: [] },
  { kind: "proposal", description: "Project proposal: problem, solution, timeline and budget tables, measures, risks", assets: [] },
  { kind: "slides", description: "Slide deck (PDF or PowerPoint): title, agenda, sections, table, chart, comparison, quote, next steps, speaker notes", assets: [] },
  { kind: "pitch", description: "Pitch deck for a loan, investors or a sale (PowerPoint or PDF): figures, chart, steps, cards, a dark closing slide, colors to change", assets: [] },
  { kind: "brand", description: "Brand file: a company's colors, fonts, logo, page setup and slide sizes, for every output", assets: [], file: "brand.yaml" },
];

/** A template's text and its asset files, or undefined for an unknown kind. */
export function template(kind: string): { text: string; assets: Record<string, string> } | undefined {
  const info = TEMPLATES.find((t) => t.kind === kind);
  if (!info) return undefined;
  const dir = join(packageRoot(), "templates");
  const file = join(dir, info.file ?? `${kind}.md`);
  if (!existsSync(file)) return undefined;
  const assets: Record<string, string> = {};
  for (const a of info.assets) assets[a] = readFileSync(join(dir, a), "utf8");
  return { text: readFileSync(file, "utf8"), assets };
}
