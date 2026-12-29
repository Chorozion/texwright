/**
 * Reading documents, bibliographies and included files as text, whatever they were saved as:
 * UTF-8 with or without a byte order mark, UTF-16 (Windows PowerShell's `>` writes it), or
 * Windows-1252, the superset of Latin-1 that old LaTeX sources use. A file that is no text at
 * all (a PDF, a Word file, a picture) is refused by name instead of being parsed as noise.
 *
 * It does not guess among the many other 8-bit encodings: a file that is not UTF-8 is read as
 * Windows-1252 and the caller says so.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import { isUtf8 } from "node:buffer";
import { readdirSync } from "node:fs";
import { basename, dirname, extname, resolve } from "node:path";
import type { Diagnostics } from "../diagnostics.js";
import { closestFix } from "../fixes.js";
import { readBytes } from "./files.js";

export type TextEncodingName = "utf-8" | "utf-8-bom" | "utf-16le" | "utf-16be" | "windows-1252";

export interface TextFile {
  text: string;
  encoding: TextEncodingName;
}

/** A file that cannot be read as text; `message` completes "X: ...", `hint` says what to do. */
export class TextFileError extends Error {
  constructor(
    message: string,
    readonly hint?: string,
  ) {
    super(message);
  }
}

/**
 * Windows-1252 from 0x80 to 0x9F, the only places it differs from Latin-1. Several Node versions
 * decode "windows-1252" as plain Latin-1 and lose the curly quotes and the euro sign.
 */
const C1 = "\u20ac\x81\u201a\u0192\u201e\u2026\u2020\u2021\u02c6\u2030\u0160\u2039\u0152\x8d\u017d\x8f\x90\u2018\u2019\u201c\u201d\u2022\u2013\u2014\u02dc\u2122\u0161\u203a\u0153\x9d\u017e\u0178";

const has = (b: Uint8Array, at: number, bytes: readonly number[]): boolean => bytes.every((x, k) => b[at + k] === x);
const ascii = (s: string): number[] => Array.from(s, (c) => c.charCodeAt(0));

const CONVERT = "Give texwright Markdown (.md), LaTeX (.tex) its JSON document tree (.json) or a Word file (.docx)";

/** What a binary file is, by its first bytes. */
function binaryKind(b: Uint8Array, name: string): string | undefined {
  if (has(b, 0, ascii("%PDF-"))) return "a PDF";
  if (has(b, 0, [0x50, 0x4b, 3, 4])) {
    const kind: Record<string, string> = { ".docx": "a Word file", ".pptx": "a PowerPoint file", ".xlsx": "an Excel file", ".odt": "an OpenDocument file", ".epub": "an EPUB book" };
    return kind[extname(name).toLowerCase()] ?? "a ZIP archive (or a Word, PowerPoint or Excel file)";
  }
  if (has(b, 0, [0xd0, 0xcf, 0x11, 0xe0])) return "an old Office file";
  if (has(b, 0, [0x89, 0x50, 0x4e, 0x47]) || has(b, 0, [0xff, 0xd8, 0xff]) || has(b, 0, ascii("GIF8")) || (has(b, 0, ascii("RIFF")) && has(b, 8, ascii("WEBP")))) return "a picture";
  if (has(b, 0, [0x1f, 0x8b])) return "a gzip archive";
  if (has(b, 0, [0, 1, 0, 0]) || has(b, 0, ascii("OTTO")) || has(b, 0, ascii("wOF"))) return "a font";
  if (has(b, 0, ascii("{\\rtf"))) return "an RTF file";
  return undefined;
}

/** Bytes as text, with the encoding found. Throws TextFileError for a file that is not text. */
export function decodeText(bytes: Uint8Array, name = ""): TextFile {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (has(buf, 0, [0xef, 0xbb, 0xbf])) return { text: buf.toString("utf8", 3), encoding: "utf-8-bom" };
  if (has(buf, 0, [0xff, 0xfe])) return { text: buf.toString("utf16le", 2), encoding: "utf-16le" };
  if (has(buf, 0, [0xfe, 0xff])) return { text: swapped(buf.subarray(2)).toString("utf16le"), encoding: "utf-16be" };
  const kind = binaryKind(buf, name);
  if (kind) throw new TextFileError(`it is ${kind}, not text`, CONVERT);
  // Zero bytes: UTF-16 without a mark has one in every other place; many anywhere else mean a binary file.
  const n = Math.min(buf.length, 4096);
  const zeros = [0, 0];
  for (let i = 0; i < n; i++) if (buf[i] === 0) zeros[i & 1]!++;
  if (zeros[1]! > n * 0.2 && zeros[0]! < n * 0.02) return { text: buf.toString("utf16le"), encoding: "utf-16le" };
  if (zeros[0]! > n * 0.2 && zeros[1]! < n * 0.02) return { text: swapped(buf).toString("utf16le"), encoding: "utf-16be" };
  if (zeros[0]! + zeros[1]! > n * 0.01 + 4) throw new TextFileError("it is a binary file, not text", CONVERT);
  if (isUtf8(buf)) return { text: buf.toString("utf8"), encoding: "utf-8" };
  // Control characters are rare in text of any encoding.
  let controls = 0;
  for (let i = 0; i < n; i++) if (buf[i]! < 32 && buf[i] !== 9 && buf[i] !== 10 && buf[i] !== 13 && buf[i] !== 12) controls++;
  if (controls > n * 0.02 + 4) throw new TextFileError("it is a binary file, not text", CONVERT);
  return { text: buf.toString("latin1").replace(/[\x80-\x9f]/g, (c) => C1[c.charCodeAt(0) - 128]!), encoding: "windows-1252" };
}

function swapped(b: Buffer): Buffer {
  return Buffer.from(b.subarray(0, b.length & ~1)).swap16();
}

/** Text in the encoding a file had, for writing it back; undefined when that encoding lacks a character. */
export function encodeText(text: string, encoding: TextEncodingName): Uint8Array | undefined {
  switch (encoding) {
    case "utf-8":
      return Buffer.from(text, "utf8");
    case "utf-8-bom":
      return Buffer.from(`\ufeff${text}`, "utf8");
    case "utf-16le":
      return Buffer.from(`\ufeff${text}`, "utf16le");
    case "utf-16be":
      return Buffer.from(`\ufeff${text}`, "utf16le").swap16();
    case "windows-1252": {
      const out = Buffer.alloc(text.length);
      for (let i = 0; i < text.length; i++) {
        const c = text.charCodeAt(i);
        const b = c < 128 || (c >= 160 && c < 256) ? c : C1.indexOf(text[i]!) < 0 ? -1 : 128 + C1.indexOf(text[i]!);
        if (b < 0) return undefined;
        out[i] = b;
      }
      return out;
    }
  }
}

/** Reads a file as text. Throws TextFileError, whose message says in plain words why it could not. */
export function readTextFile(path: string): TextFile {
  let bytes: Uint8Array;
  try {
    bytes = readBytes(path);
  } catch (e) {
    throw readFailure(path, e as NodeJS.ErrnoException);
  }
  return decodeText(bytes, path);
}

/**
 * A file the document names (\\input, a bibliography, a stylesheet), for a ParseContext: undefined when
 * there is none, for the caller to report where it was asked for. One that is there but is no text
 * is reported here and reads as empty.
 */
export function readIncluded(path: string, name: string, diagnostics: Diagnostics): string | undefined {
  let bytes: Uint8Array;
  try {
    bytes = readBytes(path);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR" || code === "ENAMETOOLONG" || code === "EINVAL") return undefined;
    const why = readFailure(path, e as NodeJS.ErrnoException);
    diagnostics.add("IO002", `Cannot read ${name}: ${why.message}`, undefined, { hint: why.hint });
    return "";
  }
  try {
    const file = decodeText(bytes, name);
    noteEncoding(file, name, diagnostics);
    return file.text;
  } catch (e) {
    if (!(e instanceof TextFileError)) throw e;
    diagnostics.add("IO002", `Cannot read ${name}: ${e.message}`);
    return "";
  }
}

/** Says when a file was not UTF-8 and its letters were read by a guess (only a note when LaTeX's inputenc declares it). */
export function noteEncoding(file: TextFile, name: string, diagnostics: Diagnostics): void {
  if (file.encoding !== "windows-1252") return;
  const declared = /\\usepackage\s*\[\s*(latin1|latin9|ansinew|cp1252)\s*\]\s*\{inputenc\}/.test(file.text);
  const k = file.text.search(/[^\x00-\x7f]/);
  const line = file.text.slice(0, k).split("\n");
  diagnostics.add("IO005", `${name} is not UTF-8; its accented letters were read as Windows-1252 (Latin-1)`, { file: name, line: line.length, col: line[line.length - 1]!.length + 1 }, {
    hint: "Save the file as UTF-8; that is certain, this is a guess",
    severity: declared ? "info" : "warning",
  });
}

function readFailure(path: string, e: NodeJS.ErrnoException): TextFileError {
  const dir = dirname(resolve(path));
  const listed = (folder: string): string[] => {
    try {
      return readdirSync(folder).slice(0, 5000);
    } catch {
      return [];
    }
  };
  switch (e.code) {
    case "ENOENT":
    case "ENOTDIR": {
      const names = listed(dir);
      const want = basename(path);
      if (!names.length) return new TextFileError("there is no such file", `The folder ${dir} does not exist or is empty`);
      const near = names.find((n) => n.toLowerCase() === want.toLowerCase()) ?? names.find((n) => !extname(want) && /\.(md|tex|json)$/i.test(n) && n.slice(0, -extname(n).length) === want) ?? closestFix(want, names, 2)?.replacement;
      return new TextFileError("there is no such file", near ? `There is ${near} in the same folder` : `Looked in ${dir}`);
    }
    case "EISDIR": {
      const docs = listed(path).filter((n) => /\.(md|tex)$/i.test(n)).slice(0, 5);
      return new TextFileError("it is a folder, not a file", docs.length ? `Name a document in it: ${docs.join(", ")}` : "Name the document itself");
    }
    case "EACCES":
    case "EPERM":
      return new TextFileError("access was denied", "Check the file's permissions");
    case "EBUSY":
      return new TextFileError("another program has it locked", "Close the program that has it open and try again");
    case "ERR_FS_FILE_TOO_LARGE":
      return new TextFileError("it is too large to read");
    default:
      return new TextFileError(`reading it failed (${e.code ?? e.message.split("\n")[0]})`);
  }
}
