/**
 * CSL-JSON reader: an array of CSL items, or {"items": [...]} as some tools
 * export it. Items are checked for an id and a type and lightly normalized:
 * numbers become strings, string or raw dates become date-parts, and names
 * given as plain strings become literal names.
 */

import type { Pos } from "../ast.js";
import { Diagnostics, offsetToPos } from "../diagnostics.js";
import { jsonOffsets, jsonProblem } from "../util/jsonpos.js";
import { parseDateString } from "./dates.js";
import { setEntrySource } from "./source.js";
import type { BibEntry, DateParts, Name } from "./types.js";

const DATE_FIELDS = ["issued", "accessed", "event-date", "original-date", "submitted"];
const NAME_FIELDS = ["author", "editor", "translator", "container-author", "collection-editor", "director", "interviewer", "recipient"];
const NAME_PARTS = ["family", "given", "literal", "non-dropping-particle", "dropping-particle", "suffix"] as const;

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

export function parseCslJson(text: string, ctx: { file?: string; diagnostics: Diagnostics }): BibEntry[] {
  const { file, diagnostics } = ctx;
  if (file) diagnostics.registerSource(file, text);
  const where = file ? { file } : undefined;
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (err) {
    const p = jsonProblem(text);
    diagnostics.add("CITE003", `Bibliography is not valid JSON: ${p?.message ?? (err as Error).message}`, p ? offsetToPos(text, p.offset, file) : where, {
      fix: p?.fix,
      hint: p?.hint ?? "CSL-JSON is an array of objects such as [{\"id\": \"doe2020\", \"type\": \"book\", \"title\": \"...\"}].",
    });
    return [];
  }
  const items = Array.isArray(data) ? data : isObject(data) && Array.isArray(data.items) ? data.items : undefined;
  if (!items) {
    diagnostics.add("CITE003", "CSL-JSON bibliography must be an array of items (or an object with an \"items\" array)", where);
    return [];
  }
  const entries: BibEntry[] = [];
  const seen = new Set<string>();
  /** Where an item stands in the file; worked out only for one that is reported. */
  const at = (index: number): Pos | { file?: string } | undefined => {
    const path = `${Array.isArray(data) ? "" : "items"}[${index}]`;
    const offset = jsonOffsets(text, [path]).get(path);
    return offset === undefined ? where : offsetToPos(text, offset, file);
  };
  let reported = 0;
  const report = (index: number, message: string, extra?: { hint?: string; severity?: "warning" }) => diagnostics.add("CITE003", message, ++reported > 20 ? where : at(index), extra);
  items.forEach((item: unknown, index: number) => {
    const label = `CSL-JSON item ${index + 1}`;
    if (!isObject(item)) {
      report(index, `${label} is not an object`);
      return;
    }
    if (typeof item.id !== "string" && typeof item.id !== "number") {
      report(index, `${label} has no "id"`, { hint: "Every item needs an id; it is the citation key." });
      return;
    }
    const id = String(item.id);
    if (seen.has(id)) {
      report(index, `Duplicate CSL-JSON id "${id}"; the first item is kept`, { severity: "warning" });
      return;
    }
    seen.add(id);
    let type = item.type;
    if (typeof type !== "string" || type === "") {
      report(index, `CSL-JSON item "${id}" has no "type"; using "document"`, { severity: "warning" });
      type = "document";
    }
    const entry = normalize({ ...item, id, type: type as string });
    setEntrySource(entry, where ?? {});
    entries.push(entry);
  });
  return entries;
}

function normalize(item: Json & { id: string; type: string }): BibEntry {
  const entry: BibEntry = { id: item.id, type: item.type };
  for (const [key, value] of Object.entries(item)) {
    if (key === "id" || key === "type") continue;
    if (DATE_FIELDS.includes(key)) {
      const date = normalizeDate(value);
      if (date) entry[key] = date;
    } else if (NAME_FIELDS.includes(key)) {
      if (Array.isArray(value)) entry[key] = value.map(normalizeName).filter((n): n is Name => n !== undefined);
    } else entry[key] = typeof value === "number" ? String(value) : value;
  }
  return entry;
}

function normalizeDate(v: unknown): DateParts | undefined {
  if (typeof v === "string" || typeof v === "number") return parseDateString(String(v));
  if (!isObject(v)) return undefined;
  const parts = v["date-parts"];
  if (Array.isArray(parts) && Array.isArray(parts[0])) {
    const nums = (parts as unknown[][]).map((p) => p.map(Number).filter(Number.isFinite));
    if (nums[0].length > 0) return { "date-parts": nums };
  }
  if (typeof v.raw === "string") return parseDateString(v.raw);
  if (typeof v.literal === "string") return { literal: v.literal };
  return undefined;
}

function normalizeName(v: unknown): Name | undefined {
  if (typeof v === "string") return v.trim() ? { literal: v.trim() } : undefined;
  if (!isObject(v)) return undefined;
  const name: Name = {};
  for (const part of NAME_PARTS) if (typeof v[part] === "string" && v[part] !== "") name[part] = v[part] as string;
  return Object.keys(name).length > 0 ? name : undefined;
}
