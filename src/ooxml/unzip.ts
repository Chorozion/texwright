/**
 * Reads ZIP archives: the packages Word and PowerPoint files are.
 *
 * It reads the central directory, then only the entries asked for. Archives come from other
 * people, so everything an entry claims is checked before it costs memory or time: sizes, counts,
 * offsets and the total unpacked. Stored and deflated entries only, which is all Office writes;
 * encrypted, split and ZIP64 archives are refused. It writes no files.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import { ZipError } from "./ziperror.js";
import { inflateRawSync } from "node:zlib";
import { crc32 } from "./zip.js";

export interface ZipLimits {
  /** Entries in the archive. */
  entries: number;
  /** One entry unpacked, in bytes. */
  entryBytes: number;
  /** All entries read, unpacked. */
  totalBytes: number;
}
export const ZIP_LIMITS: Readonly<ZipLimits> = { entries: 10_000, entryBytes: 64 * 2 ** 20, totalBytes: 256 * 2 ** 20 };

interface Entry {
  method: number;
  crc: number;
  packed: number;
  size: number;
  offset: number;
}

export class ZipReader {
  private readonly entries = new Map<string, Entry>();
  private readonly view: DataView;
  private readonly limits: ZipLimits;
  private unpacked = 0;

  /** Throws a ZipError when the bytes are not an archive this reads. */
  constructor(
    private readonly bytes: Uint8Array,
    limits: Partial<ZipLimits> = {},
  ) {
    this.limits = { ...ZIP_LIMITS, ...limits };
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const end = this.findEnd();
    const count = this.view.getUint16(end + 10, true);
    const size = this.view.getUint32(end + 12, true);
    const start = this.view.getUint32(end + 16, true);
    if (this.view.getUint16(end + 4, true) !== 0 || this.view.getUint16(end + 8, true) !== count) throw new ZipError("it is split over several files");
    if (count === 0xffff || start === 0xffffffff) throw new ZipError("it uses ZIP64");
    if (count > this.limits.entries) throw new ZipError(`it holds ${count} files; the limit is ${this.limits.entries}`);
    if (start + size > end) throw new ZipError("its directory is damaged");
    const utf8 = new TextDecoder();
    const latin = new TextDecoder("latin1");
    let at = start;
    for (let i = 0; i < count; i++) {
      if (at + 46 > end || this.view.getUint32(at, true) !== 0x02014b50) throw new ZipError("its directory is damaged");
      const flags = this.view.getUint16(at + 8, true);
      const nameLength = this.view.getUint16(at + 28, true);
      const next = at + 46 + nameLength + this.view.getUint16(at + 30, true) + this.view.getUint16(at + 32, true);
      if (next > end) throw new ZipError("its directory is damaged");
      const name = (flags & 0x800 ? utf8 : latin).decode(bytes.subarray(at + 46, at + 46 + nameLength)).replace(/\\/g, "/").replace(/^\/+/, "");
      if (flags & 1) throw new ZipError("it is encrypted");
      // The first of two entries with one name wins, so a second can't stand in for what was checked.
      const key = name.toLowerCase();
      if (!this.entries.has(key)) {
        this.entries.set(key, {
          method: this.view.getUint16(at + 10, true),
          crc: this.view.getUint32(at + 16, true),
          packed: this.view.getUint32(at + 20, true),
          size: this.view.getUint32(at + 24, true),
          offset: this.view.getUint32(at + 42, true),
        });
      }
      at = next;
    }
  }

  /** Part names, lower case (Office compares them without case). */
  names(): string[] {
    return [...this.entries.keys()];
  }

  has(name: string): boolean {
    return this.entries.has(name.toLowerCase());
  }

  /** The entry's bytes; undefined when there is none. Throws a ZipError when it is damaged or too big. */
  read(name: string): Uint8Array | undefined {
    const e = this.entries.get(name.toLowerCase());
    if (!e) return undefined;
    if (e.size > this.limits.entryBytes) throw new ZipError(`${name} is larger than ${Math.round(this.limits.entryBytes / 2 ** 20)} MB unpacked`);
    this.unpacked += e.size;
    if (this.unpacked > this.limits.totalBytes) throw new ZipError(`it unpacks to more than ${Math.round(this.limits.totalBytes / 2 ** 20)} MB`);
    if (e.offset + 30 > this.bytes.length || this.view.getUint32(e.offset, true) !== 0x04034b50) throw new ZipError(`${name} is damaged`);
    const from = e.offset + 30 + this.view.getUint16(e.offset + 26, true) + this.view.getUint16(e.offset + 28, true);
    if (from + e.packed > this.bytes.length) throw new ZipError(`${name} is cut short`);
    const packed = this.bytes.subarray(from, from + e.packed);
    let data: Uint8Array;
    if (e.method === 0) data = packed;
    else if (e.method === 8) {
      try {
        // One byte past the size it claims is enough to catch a lie without unpacking the rest.
        data = inflateRawSync(packed, { maxOutputLength: e.size + 1 });
      } catch {
        throw new ZipError(`${name} is damaged`);
      }
    } else throw new ZipError(`${name} is packed in a way this can't read (method ${e.method})`);
    if (data.length !== e.size || crc32(data) !== e.crc) throw new ZipError(`${name} is damaged`);
    return data;
  }

  /** An entry as text: UTF-8, or UTF-16 when it starts with its byte order mark. */
  text(name: string): string | undefined {
    const data = this.read(name);
    if (!data) return undefined;
    if (data[0] === 0xff && data[1] === 0xfe) return new TextDecoder("utf-16le").decode(data);
    if (data[0] === 0xfe && data[1] === 0xff) return new TextDecoder("utf-16be").decode(data);
    return new TextDecoder().decode(data);
  }

  /** Where the end-of-directory record is: last in the file but for a comment of up to 64 KB. */
  private findEnd(): number {
    const last = this.bytes.length - 22;
    for (let at = last; at >= Math.max(0, last - 0xffff); at--) {
      if (this.view.getUint32(at, true) === 0x06054b50 && at + 22 + this.view.getUint16(at + 20, true) === this.bytes.length) return at;
    }
    throw new ZipError(this.bytes[0] === 0xd0 && this.bytes[1] === 0xcf ? "it is an old Office file (.doc, .ppt) or a password-protected one" : "it is not a ZIP package, or it is cut short");
  }
}
