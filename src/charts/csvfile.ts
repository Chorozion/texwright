/**
 * The columns of a CSV file as a chart's categories and series: which column goes along the axis,
 * which are measured, and which one splits them into series. Rows that share a place are put
 * together (added up unless the chart says otherwise).
 *
 * It opens no files: the text is handed in by whoever may read the document's folder. It knows
 * CSV with commas, semicolons or tabs, not spreadsheets.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import { closestFix } from "../fixes.js";

/** Rows past this are not read: a chart is a summary, and the file is someone else's. */
const MAX_ROWS = 200_000;
const MAX_COLUMNS = 500;

export const AGGREGATES = ["sum", "mean", "count", "min", "max", "median"] as const;
export type Aggregate = (typeof AGGREGATES)[number];

export interface CsvQuestion {
  x?: string;
  y?: string[];
  /** The column whose values become the series. */
  by?: string;
  aggregate?: Aggregate;
  /** Every row is a point of its own. */
  scatter?: boolean;
}

export interface CsvAnswer {
  categories: string[];
  series: { name: string; values: string[]; x?: string[] }[];
  xName: string;
  yName?: string;
  problems: { message: string; hint?: string; severe?: boolean; /** The column asked for that is not there, and the one it may be. */ column?: string; near?: string }[];
}

/** The records of a CSV file. Quoted cells may hold separators, doubled quotes and line ends. */
export function csvRows(text: string): { rows: string[][]; cut: boolean } {
  const s = text.replace(/^\ufeff/, "");
  const first = /^\s*(?:"(?:[^"]|"")*"|[^\r\n"])*/.exec(s)?.[0].replace(/"[^"]*"/g, "") ?? "";
  const count = (c: string) => first.split(c).length - 1;
  const sep = count("\t") ? "\t" : count(";") > count(",") ? ";" : ",";
  const rows: string[][] = [];
  let row: string[] = [];
  let i = 0;
  const end = () => {
    if (row.length > 1 || row[0]) rows.push(row);
    row = [];
  };
  while (i <= s.length) {
    let cell: string;
    let k = i;
    while (s[k] === " ") k++;
    if (s[k] === '"') {
      let e = k + 1;
      for (;;) {
        e = s.indexOf('"', e);
        if (e < 0) e = s.length;
        else if (s[e + 1] === '"') {
          e += 2;
          continue;
        }
        break;
      }
      cell = s.slice(k + 1, e).replace(/""/g, '"');
      i = e + 1;
      while (i < s.length && s[i] !== sep && s[i] !== "\n" && s[i] !== "\r") i++;
    } else {
      while (k < s.length && s[k] !== sep && s[k] !== "\n" && s[k] !== "\r") k++;
      cell = s.slice(i, k);
      i = k;
    }
    if (row.length < MAX_COLUMNS) row.push(cell.replace(/\s+/g, " ").trim());
    if (i >= s.length) break;
    if (s[i] === sep) {
      i++;
      continue;
    }
    end();
    i += s[i] === "\r" && s[i + 1] === "\n" ? 2 : 1;
    if (rows.length > MAX_ROWS) return { rows: rows.slice(0, MAX_ROWS), cut: true };
  }
  end();
  return { rows, cut: false };
}

const plain = (s: string) => s.toLowerCase().replace(/[\s_-]/g, "");

/** A column's name as people write it: `unit_price` as "Unit price"; one with capitals or spaces is left alone. */
export function columnTitle(name: string): string {
  if (!/^[a-z][a-z0-9]*([_-][a-z0-9]+)*$/.test(name)) return name;
  const s = name.replace(/[_-]/g, " ");
  return s.charAt(0).toUpperCase() + s.slice(1);
}

type Read = (text: string) => { value: number | null; prefix?: string; suffix?: string; bad?: string };

/** What the chart asks of the file, answered. Problems never throw. */
export function askCsv(text: string, file: string, q: CsvQuestion, read: Read): CsvAnswer {
  const { rows: all, cut } = csvRows(text);
  const problems: CsvAnswer["problems"] = [];
  const names = all[0] ?? [];
  const rows = all.slice(1);
  const none: CsvAnswer = { categories: [], series: [], xName: "", problems };
  if (!rows.length) {
    problems.push({ message: `${file} has no rows under its header`, hint: "The first line names the columns; each line after it is a row", severe: true });
    return none;
  }
  if (cut) problems.push({ message: `${file} has more than ${MAX_ROWS.toLocaleString("en-US")} rows; the rest is left out`, severe: true });
  const list = names.slice(0, 12).join(", ") + (names.length > 12 ? ", ..." : "");
  const find = (name: string): number => {
    const exact = names.indexOf(name);
    const k = exact >= 0 ? exact : names.findIndex((n) => plain(n) === plain(name));
    if (k >= 0) return k;
    const near = closestFix(name, names, 2)?.replacement;
    problems.push({ message: `${file} has no column "${name.slice(0, 60)}"`, hint: near ? `Did you mean ${near}? Its columns are ${list}` : `Its columns are ${list}`, severe: true, column: name, ...(near ? { near } : {}) });
    return -1;
  };
  const cell = (r: string[], c: number): string => r[c] ?? "";
  const sample = rows.slice(0, 2000);
  const numeric = (c: number): boolean => {
    let ok = 0;
    let bad = 0;
    for (const r of sample) {
      const v = read(cell(r, c));
      if (v.bad) bad++;
      else if (v.value !== null) ok++;
    }
    return ok > 0 && ok >= bad;
  };

  const by = q.by === undefined ? -1 : find(q.by);
  const asked = q.y?.map(find);
  if (asked?.some((c) => c < 0) || (q.by !== undefined && by < 0)) return none;
  const every = names.map((_, k) => k);
  let x = q.x === undefined ? -1 : find(q.x);
  if (q.x !== undefined && x < 0) return none;
  if (x < 0) x = (q.scatter ? every.find((c) => c !== by && !asked?.includes(c) && numeric(c)) : every.find((c) => c !== by && !asked?.includes(c))) ?? -1;
  if (x < 0) {
    problems.push({ message: `${file} has no column left for the axis`, hint: `Name it with x:. Its columns are ${list}`, severe: true });
    return none;
  }
  let ys = asked ?? every.filter((c) => c !== x && c !== by && numeric(c));
  if (!ys.length && q.aggregate !== "count") {
    problems.push({ message: `${file} has no column of numbers to draw`, hint: `Name one with y:, or count rows with aggregate: count. Its columns are ${list}`, severe: true });
    return none;
  }
  if (by >= 0 && ys.length > 1) {
    problems.push({ message: `series: ${names[by]} splits one column; ${names[ys[0]!]} is drawn and ${ys.slice(1).map((c) => names[c]).join(", ")} left out`, hint: "Name the one to draw with y:" });
    ys = ys.slice(0, 1);
  }
  // Counting needs no numbers: the rows themselves are counted.
  const counted = q.aggregate === "count" && !asked;
  if (counted) ys = [-1];

  const wrong = { n: 0, row: 0, text: "", column: "" };
  /** The unit every number of a column is written with, "$" say; undefined when they differ. */
  const units = new Map<number, string | undefined>();
  const number = (r: string[], c: number, row: number): number | undefined => {
    if (c < 0) return 1;
    const v = read(cell(r, c));
    if (v.bad && q.aggregate === "count") return 1;
    if (v.bad && !wrong.n++) Object.assign(wrong, { row: row + 2, text: cell(r, c).slice(0, 40), column: names[c] });
    if (v.value === null) return undefined;
    const unit = v.prefix ? `<${v.prefix}` : v.suffix ? `>${v.suffix}` : "";
    if (!units.has(c)) units.set(c, unit);
    else if (units.get(c) !== unit) units.set(c, undefined);
    return v.value;
  };
  const written = (v: number, c: number): string => {
    const n = String(Number(v.toPrecision(15)));
    const unit = q.aggregate === "count" ? "" : (units.get(c) ?? "");
    if (!unit || /e/.test(n)) return n;
    return unit[0] === "<" ? n.replace(/^(-?)/, `$1${unit.slice(1).replace(/\$/g, "$$$$")}`) : n + unit.slice(1);
  };
  const told = (): void => {
    if (wrong.n) problems.push({ message: `"${wrong.text}" in row ${wrong.row} of ${file} is not a number (column ${wrong.column})${wrong.n > 1 ? `, and ${wrong.n - 1} more like it` : ""}; left out`, hint: "Leave a cell empty for a missing number", severe: true });
  };
  const groups = by < 0 ? [""] : [...new Set(rows.map((r) => cell(r, by)))];
  const title = (g: string, c: number): string => (by >= 0 ? g || "(none)" : c < 0 ? "Rows" : columnTitle(names[c]!));
  const yName = ys.length === 1 ? (counted ? "Rows" : columnTitle(names[ys[0]!]!)) : undefined;

  if (q.scatter) {
    const series = groups.flatMap((g) =>
      ys.map((c) => {
        const values: string[] = [];
        const at: string[] = [];
        rows.forEach((r, k) => {
          if (by >= 0 && cell(r, by) !== g) return;
          const v = number(r, c, k);
          const h = number(r, x, k);
          if (v === undefined || h === undefined) return;
          values.push(String(v));
          at.push(String(h));
        });
        return { name: title(g, c), values, x: at };
      }),
    );
    told();
    return { categories: [], series, xName: columnTitle(names[x]!), ...(yName ? { yName } : {}), problems };
  }

  const places = new Map<string, number>();
  for (const r of rows) {
    const v = cell(r, x);
    if (!places.has(v)) places.set(v, places.size);
  }
  let shared = 0;
  const series = groups.flatMap((g) =>
    ys.map((c) => {
      const found: number[][] = Array.from({ length: places.size }, () => []);
      rows.forEach((r, k) => {
        if (by >= 0 && cell(r, by) !== g) return;
        const v = number(r, c, k);
        if (v !== undefined) found[places.get(cell(r, x))!]!.push(v);
      });
      shared = Math.max(shared, ...found.slice(0, 50_000).map((f) => f.length));
      return { name: title(g, c), found, c };
    }),
  );
  told();
  if (shared > 1 && !q.aggregate) {
    const other = every.filter((c) => c !== x && c !== by && !ys.includes(c) && !numeric(c)).map((c) => names[c]);
    problems.push({
      message: `Several rows of ${file} share a value of ${names[x]}${by >= 0 ? ` and ${names[by]}` : ""}; they are added up`,
      hint: `Say aggregate: sum if that is right, or mean, median, min, max, count${by < 0 && other.length ? `; series: ${other[0]} draws them apart` : ""}`,
    });
  }
  const how = q.aggregate ?? "sum";
  return {
    categories: [...places.keys()],
    series: series.map((s) => ({ name: s.name, values: s.found.map((f) => (f.length ? written(together(f, how), s.c) : how === "count" ? "0" : "")) })),
    xName: columnTitle(names[x]!),
    ...(yName ? { yName } : {}),
    problems,
  };
}

function together(f: number[], how: Aggregate): number {
  const sum = () => f.reduce((a, v) => a + v, 0);
  if (how === "count") return f.length;
  if (how === "mean") return sum() / f.length;
  if (how === "min") return f.reduce((a, v) => Math.min(a, v), Infinity);
  if (how === "max") return f.reduce((a, v) => Math.max(a, v), -Infinity);
  if (how === "median") {
    const s = [...f].sort((a, b) => a - b);
    const m = s.length >> 1;
    return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
  }
  return sum();
}
