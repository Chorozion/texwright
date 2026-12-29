/**
 * Where things are in JSON text: the place and nature of a syntax error, in plain words, and the
 * position of a value by its path. JSON.parse reads the document; this runs only when something is
 * wrong with it, because JSON.parse's messages differ between Node versions and often name no place.
 *
 * It builds no values and it is no lenient parser: what it cannot read, texwright does not read.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import type { FixSpec } from "../diagnostics.js";
import { childPath } from "./validate.js";

export interface JsonProblem {
  offset: number;
  message: string;
  hint?: string;
  /** An edit at `offset`. */
  fix?: Pick<FixSpec, "old" | "new" | "safe">;
}

class Found extends Error {
  constructor(readonly problem: JsonProblem) {
    super(problem.message);
  }
}

const MAX_DEPTH = 1500;

class Scan {
  i = 0;
  constructor(
    private readonly s: string,
    /** Called with every value's path and offset. */
    private readonly seen?: (path: string, offset: number) => void,
  ) {}

  private stop(message: string, offset = this.i, hint?: string, fix?: JsonProblem["fix"]): never {
    throw new Found({ message, offset, ...(hint ? { hint } : {}), ...(fix ? { fix } : {}) });
  }

  private space(): void {
    while (/[ \t\r\n\ufeff]/.test(this.s[this.i] ?? "")) this.i++;
    if (this.s.startsWith("//", this.i) || this.s.startsWith("/*", this.i)) this.stop("JSON has no comments", this.i, "Remove the comment");
  }

  document(): void {
    this.space();
    if (this.i >= this.s.length) this.stop("The text is empty", 0);
    this.value("", 0);
    this.space();
    if (this.i < this.s.length) this.stop("There is text after the end of the JSON value", this.i, "A closing } or ] too many, or two values in one file");
  }

  private value(path: string, depth: number): void {
    if (depth > MAX_DEPTH) this.stop("nested too deeply");
    const s = this.s;
    this.seen?.(path, this.i);
    const c = s[this.i];
    if (c === "{") this.object(path, depth);
    else if (c === "[") this.array(path, depth);
    else if (c === '"') this.string();
    else if (c === undefined) this.stop("The text ends where a value should be: it was cut off", Math.max(0, s.trimEnd().length - 1));
    else {
      const word = /^[^\s,\]}:]+/.exec(s.slice(this.i, this.i + 60))?.[0] ?? c;
      if (/^(true|false|null)$/.test(word) || /^-?(0|[1-9]\d*)(\.\d+)?([eE][-+]?\d+)?$/.test(word)) this.i += word.length;
      else if (c === "'") this.stop("Strings need double quotes in JSON, not single ones", this.i, 'Write "..."');
      else {
        const other: Record<string, string> = { True: "true", False: "false", None: "null", undefined: "null", NaN: "null" };
        const now = Object.hasOwn(other, word) ? other[word] : undefined;
        if (c === "," || c === "}" || c === "]" || c === ":") this.stop(`There is a "${c}" where a value should be`);
        this.stop(`"${word.slice(0, 30)}" is not a JSON value`, this.i, now ? `Write ${now}` : "Put text in double quotes", now ? { old: word, new: now, safe: true } : undefined);
      }
    }
  }

  private object(path: string, depth: number): void {
    const open = this.i++;
    this.space();
    if (this.s[this.i] === "}") {
      this.i++;
      return;
    }
    for (;;) {
      this.space();
      const at = this.i;
      if (this.s[at] !== '"') {
        if (at >= this.s.length) this.unclosed("{", "}", open);
        const word = /^[\w$-]+(?=\s*:)/.exec(this.s.slice(at, at + 80))?.[0];
        this.stop(this.s[at] === "'" ? "Names need double quotes in JSON, not single ones" : "A name in double quotes should be here", at, word ? `Write "${word}"` : undefined, word ? { old: word, new: `"${word}"`, safe: true } : undefined);
      }
      const key = this.string();
      this.space();
      if (this.s[this.i] !== ":") this.stop(`There is no ":" after the name ${JSON.stringify(key)}`);
      this.i++;
      this.space();
      this.value(this.seen ? childPath(path, key) : "", depth + 1);
      if (this.next("{", "}", open)) return;
    }
  }

  private array(path: string, depth: number): void {
    const open = this.i++;
    this.space();
    if (this.s[this.i] === "]") {
      this.i++;
      return;
    }
    for (let k = 0; ; k++) {
      this.space();
      this.value(this.seen ? `${path}[${k}]` : "", depth + 1);
      if (this.next("[", "]", open)) return;
    }
  }

  /** After a member: past the comma (false) or past the end (true). */
  private next(opens: string, closes: string, open: number): boolean {
    this.space();
    const at = this.i;
    const c = this.s[at];
    if (c === closes) {
      this.i++;
      return true;
    }
    if (c === ",") {
      this.i++;
      this.space();
      if (this.s[this.i] === closes) this.stop(`There is a comma before the closing ${closes}`, at, "Remove the comma: JSON allows none after the last item", { old: ",", new: "", safe: true });
      return false;
    }
    if (c === undefined) this.unclosed(opens, closes, open);
    if (c === "}" || c === "]") this.stop(`The ${opens} is closed by ${c}`, at, `Close it with ${closes}`);
    this.stop("A comma is missing between two items", at, `Put a comma before ${JSON.stringify(this.s.slice(at, at + 12))}. If this is inside a text, a " in it needs a backslash: \\"`);
  }

  private unclosed(opens: string, closes: string, open: number): never {
    this.stop(`This ${opens} is never closed: the text ends too soon`, open, `The document was cut off, or a ${closes} is missing at its end`);
  }

  private string(): string {
    const s = this.s;
    const open = this.i++;
    for (;;) {
      const c = s[this.i];
      if (c === undefined) this.stop("This string is never closed", open, 'Add the closing "');
      if (c === '"') {
        this.i++;
        try {
          return JSON.parse(s.slice(open, this.i)) as string;
        } catch {
          return "";
        }
      }
      if (c === "\\") {
        const e = s[this.i + 1] ?? "";
        if (e === "u" ? !/^[0-9a-fA-F]{4}$/.test(s.slice(this.i + 2, this.i + 6)) : !'"\\/bfnrt'.includes(e) || !e) {
          const name = /^\\[A-Za-z]*/.exec(s.slice(this.i, this.i + 40))![0];
          this.stop(`"${name || "\\"}" in a string: a backslash is written twice in JSON`, this.i, `Write \\${name}`, { old: name, new: `\\${name}`, safe: true });
        }
        this.i += 2;
        continue;
      }
      if (c < " ") {
        const what = c === "\n" || c === "\r" ? ["line break", "\\n"] : c === "\t" ? ["tab", "\\t"] : ["control character", "\\u...."];
        this.stop(`There is a ${what[0]} inside a string`, this.i, `Write it as ${what[1]}, or close the string before it`);
      }
      this.i++;
    }
  }
}

/** The first syntax error of JSON text that JSON.parse refused; undefined when this reader finds none. */
export function jsonProblem(text: string): JsonProblem | undefined {
  try {
    new Scan(text).document();
  } catch (e) {
    if (e instanceof Found) return e.problem;
    throw e;
  }
  return undefined;
}

/** Offsets of the values with these paths (as validate() writes them); a missing one gets its nearest container's. */
export function jsonOffsets(text: string, paths: readonly string[]): Map<string, number> {
  const all = new Map<string, number>();
  const wanted = new Set<string>();
  for (const p of paths) for (let q: string | undefined = p; q !== undefined; q = parentPath(q)) wanted.add(q);
  try {
    new Scan(text, (path, offset) => {
      if (wanted.has(path)) all.set(path, offset);
    }).document();
  } catch (e) {
    if (!(e instanceof Found)) throw e;
  }
  const out = new Map<string, number>();
  for (const p of paths) {
    let q: string | undefined = p;
    while (q !== undefined && !all.has(q)) q = parentPath(q);
    if (q !== undefined) out.set(p, all.get(q)!);
  }
  return out;
}

function parentPath(path: string): string | undefined {
  if (!path) return undefined;
  const m = /^(.*?)(?:\.[A-Za-z_$][\w$-]*|\[(?:\d+|"(?:[^"\\]|\\.)*")\]|^[A-Za-z_$][\w$-]*)$/s.exec(path);
  return m ? m[1]! : "";
}
