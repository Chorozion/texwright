/**
 * A ZIP container writer for Office files, from the PKWARE APPNOTE: stored or
 * deflated entries, UTF-8 names, one fixed timestamp so that the same document
 * gives the same bytes. No ZIP64: an entry or archive past 4 GB, or more than
 * 65,535 entries, is refused. It writes archives; it does not read them.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import zlib from "node:zlib";

let table: Uint32Array | undefined;

/** CRC-32 (IEEE). sx: node:zlib has it only from 20.15 and 22.2, and a named import would fail to load before that. */
export function crc32(data: Uint8Array): number {
  const own = (zlib as { crc32?: (d: Uint8Array) => number }).crc32;
  if (typeof own === "function") return own(data) >>> 0;
  if (!table) {
    table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = table[(c ^ data[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Already compressed: deflating them again costs time and gains nothing. */
const STORED = /\.(png|jpe?g|gif|emf\.gz)$/i;
/** 1980-01-01 00:00, the earliest time the format can say. */
const DOS_DATE = 0x0021;
const MAX = 0xffffffff;

export class ZipWriter {
  private readonly chunks: Buffer[] = [];
  private readonly directory: Buffer[] = [];
  private readonly names = new Set<string>();
  private offset = 0;

  /** Adds a file. Names use "/" and are unique; Office wants "[Content_Types].xml" first. */
  add(name: string, data: string | Uint8Array): void {
    if (!name || name.startsWith("/") || name.includes("\\") || name.split("/").includes("..")) throw new Error(`zip: bad entry name ${JSON.stringify(name)}`);
    if (this.names.has(name.toLowerCase())) throw new Error(`zip: ${name} added twice`);
    if (this.names.size >= 0xffff) throw new Error("zip: too many files");
    this.names.add(name.toLowerCase());
    const raw = typeof data === "string" ? Buffer.from(data, "utf8") : Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    let packed: Buffer = raw;
    let method = 0;
    if (raw.length > 64 && !STORED.test(name)) {
      const d = zlib.deflateRawSync(raw, { level: 6 });
      if (d.length < raw.length) {
        packed = d;
        method = 8;
      }
    }
    const file = Buffer.from(name, "utf8");
    if (raw.length > MAX || this.offset + packed.length + file.length + 30 > MAX) throw new Error("zip: the file would be larger than 4 GB");
    const crc = crc32(raw);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // names are UTF-8
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(file.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    local.copy(entry, 6, 4, 28); // version needed to name length: the same fields
    entry.writeUInt32LE(this.offset, 42);
    this.directory.push(entry, file);
    this.chunks.push(local, file, packed);
    this.offset += 30 + file.length + packed.length;
  }

  has(name: string): boolean {
    return this.names.has(name.toLowerCase());
  }

  finish(): Uint8Array {
    const dir = Buffer.concat(this.directory);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(this.names.size, 8);
    end.writeUInt16LE(this.names.size, 10);
    end.writeUInt32LE(dir.length, 12);
    end.writeUInt32LE(this.offset, 16);
    if (this.offset + dir.length + 22 > MAX) throw new Error("zip: the file would be larger than 4 GB");
    return Buffer.concat([...this.chunks, dir, end]);
  }
}
