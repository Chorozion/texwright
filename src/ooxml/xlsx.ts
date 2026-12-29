/**
 * A small Excel workbook: one sheet of text and numbers, for the data behind a chart in a Word or
 * PowerPoint file ("Edit Data" opens it). SpreadsheetML by ECMA-376: shared strings, one number
 * format per column. No formulas, no styling beyond that, and it doesn't read workbooks.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import { XML_HEAD, el, xmlText } from "./xml.js";
import { ZipWriter } from "./zip.js";

export type CellValue = string | number | null;

export interface SheetData {
  /** The sheet's name; formulas in a chart refer to it. */
  name: string;
  /** Rows of cells, the first one the heading. */
  rows: CellValue[][];
  /** Excel number format per column, already checked (see numberFormat). */
  formats?: (string | undefined)[];
}

export const XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

const NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const KIND = "application/vnd.openxmlformats-officedocument.spreadsheetml";
/** Excel's own limits. */
export const MAX_ROWS = 1048576;
export const MAX_COLUMNS = 16384;

/** A column's letters: 0 is A, 26 is AA. */
export function columnName(index: number): string {
  let s = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

/** A sheet name Excel accepts: at most 31 characters, none of []:*?/\, no quote at either end. */
export function sheetName(s: string): string {
  return s.replace(/[[\]:*?/\\\u0000-\u001f]/g, " ").replace(/^'+|'+$/g, "").trim().slice(0, 31).trim() || "Sheet1";
}

/** A number as a workbook and a chart's cache both write it. */
export function numberText(v: number): string {
  return Object.is(v, -0) || !Number.isFinite(v) ? "0" : String(v);
}

/**
 * An Excel number format that is safe to write, or "General". sx! Excel refuses a whole workbook
 * for one bad format code, and the code comes from the document: letters are quoted, and anything
 * that can't be a plain number format is dropped.
 */
export function numberFormat(code: string | undefined): string {
  const s = (code ?? "").trim();
  if (!s || s.length > 60 || /^general$/i.test(s)) return "General";
  const sections: string[] = [""];
  const add = (t: string): void => {
    sections[sections.length - 1] += t;
  };
  let literal = "";
  const flush = (): void => {
    if (literal) add(`"${literal}"`);
    literal = "";
  };
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (c === '"' || c === "\\") {
      const end = c === '"' ? s.indexOf('"', i + 1) : i + 2;
      if (end < 0 || end > s.length) return "General";
      literal += s.slice(i + 1, end).replace(/["\u0000-\u001f]/g, "");
      i = c === '"' ? end : end - 1;
    } else if (/^E[+-]0/.test(s.slice(i, i + 3)) && /[0#]$/.test(sections[sections.length - 1]!) && !literal) {
      add(s.slice(i, i + 2));
      i++;
    } else if (/[0#?.,%$€£¥()+\- ]/.test(c)) {
      flush();
      add(c);
    } else if (c === ";") {
      flush();
      sections.push("");
    } else literal += c.replace(/["\u0000-\u001f]/g, "");
  }
  flush();
  const bare = sections.map((x) => x.replace(/"[^"]*"/g, ""));
  if (sections.length > 4 || !/[0#?]/.test(bare[0]!) || bare.some((x) => (x.match(/\./g) ?? []).length > 1 || /[0#?] +[0#?]/.test(x) || /,,,,/.test(x))) return "General";
  return sections.join(";");
}

/** The workbook's bytes. The same data gives the same bytes. */
export function writeXlsx(sheet: SheetData): Uint8Array {
  const strings = new Map<string, number>();
  const shared = (s: string): number => {
    let n = strings.get(s);
    if (n === undefined) strings.set(s, (n = strings.size));
    return n;
  };
  const formats = [...new Set((sheet.formats ?? []).filter((f): f is string => !!f && f !== "General"))];
  const styleOf = (column: number): number | undefined => {
    const f = sheet.formats?.[column];
    return f && f !== "General" ? formats.indexOf(f) + 1 : undefined;
  };
  const rows = sheet.rows.slice(0, MAX_ROWS).map((r) => r.slice(0, MAX_COLUMNS));
  let count = 0;
  const body = rows
    .map((row, y) => {
      const cells = row.map((v, x) => {
        const ref = `${columnName(x)}${y + 1}`;
        if (v === null || v === "") return "";
        if (typeof v === "number") return el("c", { r: ref, s: styleOf(x) }, `<v>${numberText(v)}</v>`);
        count++;
        return el("c", { r: ref, t: "s" }, `<v>${shared(v)}</v>`);
      });
      return el("row", { r: y + 1 }, ...cells);
    })
    .join("");
  const width = Math.max(1, ...rows.map((r) => r.length));
  const name = sheetName(sheet.name);
  const types = el(
    "Types",
    { xmlns: "http://schemas.openxmlformats.org/package/2006/content-types" },
    el("Default", { Extension: "rels", ContentType: "application/vnd.openxmlformats-package.relationships+xml" }),
    el("Default", { Extension: "xml", ContentType: "application/xml" }),
    el("Override", { PartName: "/xl/workbook.xml", ContentType: `${KIND}.sheet.main+xml` }),
    el("Override", { PartName: "/xl/worksheets/sheet1.xml", ContentType: `${KIND}.worksheet+xml` }),
    el("Override", { PartName: "/xl/styles.xml", ContentType: `${KIND}.styles+xml` }),
    el("Override", { PartName: "/xl/sharedStrings.xml", ContentType: `${KIND}.sharedStrings+xml` }),
  );
  const rels = (...list: [string, string][]): string =>
    el("Relationships", { xmlns: "http://schemas.openxmlformats.org/package/2006/relationships" }, ...list.map(([type, target], i) => el("Relationship", { Id: `rId${i + 1}`, Type: `${REL}/${type}`, Target: target })));
  const xf = (id: number, base: boolean): string => el("xf", { numFmtId: id, fontId: 0, fillId: 0, borderId: 0, ...(base ? {} : { xfId: 0 }), ...(id ? { applyNumberFormat: 1 } : {}) });
  const styles = el(
    "styleSheet",
    { xmlns: NS },
    // Codes below 164 are Excel's built-in ones.
    formats.length > 0 && el("numFmts", { count: formats.length }, ...formats.map((f, i) => el("numFmt", { numFmtId: 164 + i, formatCode: f }))),
    '<fonts count="1"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font></fonts>',
    '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>',
    '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>',
    el("cellStyleXfs", { count: 1 }, xf(0, true)),
    el("cellXfs", { count: formats.length + 1 }, xf(0, false), ...formats.map((_, i) => xf(164 + i, false))),
    '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>',
  );
  const zip = new ZipWriter();
  zip.add("[Content_Types].xml", XML_HEAD + types);
  zip.add("_rels/.rels", XML_HEAD + rels(["officeDocument", "xl/workbook.xml"]));
  zip.add("xl/workbook.xml", XML_HEAD + el("workbook", { xmlns: NS, "xmlns:r": REL }, el("sheets", null, el("sheet", { name, sheetId: 1, "r:id": "rId1" }))));
  zip.add("xl/_rels/workbook.xml.rels", XML_HEAD + rels(["worksheet", "worksheets/sheet1.xml"], ["styles", "styles.xml"], ["sharedStrings", "sharedStrings.xml"]));
  zip.add(
    "xl/worksheets/sheet1.xml",
    XML_HEAD +
      el(
        "worksheet",
        { xmlns: NS, "xmlns:r": REL },
        el("dimension", { ref: `A1:${columnName(width - 1)}${Math.max(1, rows.length)}` }),
        '<sheetViews><sheetView workbookViewId="0"/></sheetViews>',
        el("sheetFormatPr", { defaultRowHeight: 15 }),
        el("cols", null, el("col", { min: 1, max: width, width: 16, customWidth: 1 })),
        body ? el("sheetData", null, body) : "<sheetData/>",
      ),
  );
  zip.add("xl/styles.xml", XML_HEAD + styles);
  // Excel keeps spaces at the ends of a string only when told to.
  const si = [...strings.keys()].map((s) => `<si><t${/^\s|\s$|\n/.test(s) ? ' xml:space="preserve"' : ""}>${xmlText(s.slice(0, 32767))}</t></si>`).join("");
  zip.add("xl/sharedStrings.xml", XML_HEAD + el("sst", { xmlns: NS, count, uniqueCount: strings.size }, si));
  return zip.finish();
}
