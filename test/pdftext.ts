/**
 * A PDF as text for tests that look inside one: the file's bytes, then the small objects its
 * object streams hold, written out as "N 0 obj ... endobj". Only for reading what
 * src/pdf/serialize.ts wrote; it follows no cross-references.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import { inflateSync } from "node:zlib";

/** One object inside an object stream. */
export interface PackedObject {
  num: number;
  /** The object stream's number, and the object's place in it. */
  stream: number;
  place: number;
  body: string;
}

/** The objects in a file's object streams. */
export function packedObjects(bytes: Uint8Array): PackedObject[] {
  const s = Buffer.from(bytes).toString("latin1");
  const out: PackedObject[] = [];
  for (const m of s.matchAll(/(\d+) 0 obj\n<< \/Type \/ObjStm \/N (\d+) \/First (\d+) \/Filter \/FlateDecode \/Length (\d+) >>\nstream\n/g)) {
    const at = m.index + m[0].length;
    const text = inflateSync(Buffer.from(bytes.buffer, bytes.byteOffset + at, Number(m[4]))).toString("latin1");
    const first = Number(m[3]);
    const head = text.slice(0, first).trim().split(" ").map(Number);
    for (let k = 0; k < Number(m[2]); k++) {
      const end = k + 1 < Number(m[2]) ? first + head[2 * k + 3]! : text.length;
      out.push({ num: head[2 * k]!, stream: Number(m[1]), place: k, body: text.slice(first + head[2 * k + 1]!, end - 1) });
    }
  }
  return out;
}

/** The file as latin1 text, its packed objects after it. */
export function pdfText(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("latin1") + packedObjects(bytes).map((o) => `${o.num} 0 obj\n${o.body}\nendobj\n`).join("");
}
