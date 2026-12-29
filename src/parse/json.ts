/** JSON input: a texwright document tree, validated against the schema. */

import { type Document, emptyDocument } from "../ast.js";
import { offsetToPos } from "../diagnostics.js";
import { validateDocument } from "../schema.js";
import { jsonOffsets, jsonProblem } from "../util/jsonpos.js";
import type { ParseContext } from "./context.js";

const MAX_JSON_DEPTH = 400;

/** Nesting depth of a JSON value, computed without recursion. */
function maxDepth(value: unknown): number {
  let max = 0;
  const stack: [unknown, number][] = [[value, 1]];
  while (stack.length) {
    const [v, d] = stack.pop()!;
    if (d > max) max = d;
    if (d > MAX_JSON_DEPTH) return d;
    if (v && typeof v === "object") for (const child of Object.values(v as object)) stack.push([child, d + 1]);
  }
  return max;
}

/**
 * "\\frac" written with one backslash in JSON is a form feed and "rac": valid JSON, wrong formula.
 * (\\alpha is not valid JSON at all and is reported as such.)
 */
function lostBackslashes(text: string, ctx: ParseContext): void {
  let n = 0;
  const re = /(?<!\\)(?:\\\\)*(\\(?:frac|forall|floor|beta|begin|bar|binom|mathbb|boldsymbol|big[lr]?|times|theta|text(?:bf|it|tt|rm)?|tilde|tfrac|rho|right(?:arrow)?|rangle|rceil|rfloor|nabla|notin|newcommand))(?![A-Za-z])/g;
  for (const m of text.matchAll(re)) {
    if (++n > 20) return;
    const old = m[1]!;
    ctx.diagnostics.add("SRC001", `${old} loses its backslash in JSON, where \\${old[1]} is a control character`, offsetToPos(text, m.index + m[0].length - old.length, ctx.file), {
      severity: "error",
      hint: `Write \\${old}`,
      fix: { old, new: `\\${old}`, safe: true },
    });
  }
}

export function parseJsonDocument(text: string, ctx: ParseContext): Document {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (e) {
    const p = jsonProblem(text);
    const pos = p ? offsetToPos(text, p.offset, ctx.file) : ctx.file ? { file: ctx.file } : undefined;
    ctx.diagnostics.add("JSON001", `Not valid JSON: ${p?.message ?? (e as Error).message}`, pos, { hint: p?.hint, fix: p?.fix });
    return emptyDocument();
  }
  // Validation and every later stage recurse through the tree; refuse absurd nesting up front.
  const depth = maxDepth(data);
  if (depth > MAX_JSON_DEPTH) {
    ctx.diagnostics.add("JSON001", `Document nests ${depth} levels deep; the limit is ${MAX_JSON_DEPTH}`, ctx.file ? { file: ctx.file } : undefined);
    return emptyDocument();
  }
  // Accept a bare block list as a convenience for agents.
  if (Array.isArray(data)) data = { texwright: 1, meta: {}, blocks: data };
  if (data && typeof data === "object" && !("texwright" in data)) data = { texwright: 1, meta: {}, ...(data as object) };
  lostBackslashes(text, ctx);
  const result = validateDocument(data, 25);
  if (!result.ok) {
    // A bare block list is checked as `blocks`; in the text its paths begin with the index.
    const bare = text.trimStart()[0] === "[";
    const inText = (path: string) => (bare ? path.replace(/^blocks/, "") : path);
    const at = jsonOffsets(text, result.issues.map((i) => inText(i.path)));
    for (const issue of result.issues) {
      const offset = at.get(inText(issue.path));
      ctx.diagnostics.add("JSON001", `${issue.path || "(root)"}: ${issue.message}`, offset !== undefined ? offsetToPos(text, offset, ctx.file) : ctx.file ? { file: ctx.file } : undefined, {
        hint: issue.hint ?? "Run `texwright schema` for the document format",
        fix: issue.fix,
      });
    }
    return emptyDocument();
  }
  return result.document;
}
