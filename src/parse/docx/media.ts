/**
 * Pictures out of a Word file: what kind it is by its first bytes (never by
 * its name), its size, and the data: address that holds it in the tree.
 * Nothing is written to disk here and no name from the file is used.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import { isJpeg, parseJpeg } from "../../pdf/jpeg.js";

export interface PictureKind {
  mime: string;
  /** Natural size in points, at 96 dots an inch; undefined when the file does not say. */
  width?: number;
  height?: number;
}

/** What the bytes are; undefined for a format no writer here can show. */
export function pictureKind(b: Uint8Array): PictureKind | undefined {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const head = String.fromCharCode(...b.subarray(0, 12));
  const size = (mime: string, w: number, h: number): PictureKind => (w > 0 && h > 0 ? { mime, width: w * 0.75, height: h * 0.75 } : { mime });
  if (head.startsWith("\x89PNG\r\n\x1a\n") && b.length > 32) return size("image/png", v.getUint32(16), v.getUint32(20));
  if (isJpeg(b)) {
    try {
      const j = parseJpeg(b);
      return size("image/jpeg", j.width, j.height);
    } catch {
      return undefined;
    }
  }
  if (/^GIF8[79]a/.test(head) && b.length > 13) return size("image/gif", v.getUint16(6, true), v.getUint16(8, true));
  if (head.startsWith("BM") && b.length > 54) return size("image/bmp", Math.abs(v.getInt32(18, true)), Math.abs(v.getInt32(22, true)));
  if (head.startsWith("RIFF") && head.slice(8) === "WEBP") return { mime: "image/webp" };
  const start = new TextDecoder().decode(b.subarray(0, 2000));
  const svg = /<svg\b[^>]*>/.exec(start)?.[0];
  if (svg !== undefined || (/^\s*<(\?xml|!--|!DOCTYPE svg)/.test(start) && start.includes("<svg"))) {
    const side = (name: string): number => {
      const m = new RegExp(`\\s${name}\\s*=\\s*["']\\s*([\\d.]+)\\s*(px|pt|in|cm|mm)?\\s*["']`).exec(svg ?? "");
      return m ? Number(m[1]) * ({ px: 0.75, pt: 1, in: 72, cm: 72 / 2.54, mm: 7.2 / 2.54 }[m[2] ?? "px"] ?? 0.75) : 0;
    };
    const [w, h] = [side("width"), side("height")];
    return w > 0 && h > 0 ? { mime: "image/svg+xml", width: w, height: h } : { mime: "image/svg+xml" };
  }
  return undefined;
}

export const dataUri = (mime: string, bytes: Uint8Array): string => `data:${mime};base64,${Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64")}`;
