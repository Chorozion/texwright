/**
 * What a check found, in the one shape every checker reports in (pages here,
 * slides from src/slides), and where a diagnostic was seen on the page.
 *
 * sx: the page and box travel beside a Diagnostic and not in it, so that the
 * diagnostics of convert() and check() keep the shape agents already read.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import type { Diagnostic, Fix, Severity } from "../diagnostics.js";
import type { Bounds } from "./inspect.js";

export interface FindingPlace {
  page?: number;
  slide?: number;
  /** x, y, width, height in points from the page's or slide's top-left corner. */
  box?: Bounds;
  file?: string;
  /** Source line and column. */
  line?: number;
  col?: number;
  /** What it concerns: table, cell, text, image, header ... */
  element?: string;
}

/** The generic finding: what decks and other checkers hand to the quality report. */
export interface Finding {
  code: string;
  severity: Severity;
  message?: string;
  hint?: string;
  where: FindingPlace;
  /** What was measured, in points unless the name says otherwise. */
  measured?: Record<string, number | string>;
  /** Already put right by the layout. */
  repaired?: boolean;
  /** An edit that puts it right. */
  fix?: Fix;
}

interface Seen {
  page?: number;
  slide?: number;
  box?: Bounds;
  element?: string;
  measured?: Record<string, number | string>;
  repaired?: boolean;
}

const SEEN = new WeakMap<Diagnostic, Seen>();

/** Notes where on the pages a diagnostic was found. */
export function place(d: Diagnostic, seen: Seen): void {
  SEEN.set(d, seen);
}

export function findingOf(d: Diagnostic): Finding {
  const s = SEEN.get(d);
  return {
    code: d.code,
    severity: d.severity,
    message: d.message,
    ...(d.hint ? { hint: d.hint } : {}),
    where: {
      ...(s?.page !== undefined ? { page: s.page } : {}),
      ...(s?.slide !== undefined ? { slide: s.slide } : {}),
      ...(s?.box ? { box: s.box } : {}),
      ...(d.file ? { file: d.file } : {}),
      ...(d.line !== undefined ? { line: d.line } : {}),
      ...(d.col !== undefined ? { col: d.col } : {}),
      ...(s?.element ? { element: s.element } : {}),
    },
    ...(s?.measured ? { measured: s.measured } : {}),
    ...(s?.repaired ? { repaired: true } : {}),
    ...(d.fix ? { fix: d.fix } : {}),
  };
}
