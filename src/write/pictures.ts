/**
 * Pictures of a document that goes to Markdown: those the tree holds as data:
 * addresses (from a Word file, or drawn here) become files in one folder
 * beside the text, and relative addresses follow the text when it is written
 * to another folder than its source.
 *
 * The names are image1.png, image2.jpg and so on, never a name from the
 * document, so nothing can land outside the folder. It writes nothing itself.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */
import { relative, resolve } from "node:path";
import type { Document, Inline } from "../ast.js";
import { pictureKind } from "../parse/docx/media.js";
import { allInlines } from "../transform/numbering.js";

export interface MediaFile {
  /** Relative to the document written, with forward slashes: "report-media/image1.png". */
  path: string;
  data: Uint8Array;
}

const EXT: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/bmp": "bmp", "image/webp": "webp", "image/svg+xml": "svg" };

/** Takes the pictures out of the tree, which gets their new addresses. */
export function takePictures(doc: Document, folder: string): MediaFile[] {
  const files: MediaFile[] = [];
  const known = new Map<string, string>();
  pictures(doc, (i) => {
    const m = /^data:([\w.+-]+\/[\w.+-]+)?((?:;[^;,]*)*),/i.exec(i.src.slice(0, 200));
    if (!m) return;
    let path = known.get(i.src);
    if (path === undefined) {
      let data: Uint8Array;
      try {
        const body = i.src.slice(m[0].length);
        data = /;base64$/i.test(m[2] ?? "") ? new Uint8Array(Buffer.from(body, "base64")) : new TextEncoder().encode(decodeURIComponent(body));
      } catch {
        return;
      }
      const kind = pictureKind(data);
      if (!kind) return;
      path = `${folder}/image${files.length + 1}.${EXT[kind.mime] ?? "png"}`;
      files.push({ path, data });
      known.set(i.src, path);
    }
    i.src = path;
  });
  return files;
}

/** Relative picture and bibliography addresses, seen from `to` instead of `from`. */
export function movePaths(doc: Document, from: string, to: string): void {
  if (resolve(from) === resolve(to)) return;
  const move = (p: string) => (/^([a-z][a-z0-9+.-]*:|[\\/]|#)/i.test(p) ? p : relative(resolve(to), resolve(from, p)).replace(/\\/g, "/") || p);
  pictures(doc, (i) => {
    i.src = move(i.src);
  });
  if (doc.meta.bibliography) doc.meta.bibliography = doc.meta.bibliography.map(move);
}

function pictures(doc: Document, visit: (i: Extract<Inline, { t: "Image" }>) => void): void {
  allInlines(doc, (i) => {
    if (i.t === "Image") visit(i);
  });
}
