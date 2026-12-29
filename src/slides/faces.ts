/**
 * The typefaces a deck is measured and drawn with: the brand's own faces when it brings any,
 * else the installed family its name refers to, else an installed sans, else the bundled faces.
 *
 * It does not lay text out (measure.ts) and never reads a font outside the folders the image
 * policy allows (typeset/brandfonts.ts checks that).
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import type { Brand } from "../brand.js";
import { Diagnostics } from "../diagnostics.js";
import { type Font, bundledFont, findSystemFont } from "../font/index.js";
import type { TextStyle } from "../layout/index.js";
import { withDocumentFonts } from "../typeset/brandfonts.js";
import { type Family, resolver, theme } from "../typeset/style.js";
import type { ImagePolicy } from "../write/assets.js";

export type FaceRole = "heading" | "body" | "mono";

export interface Faces {
  heading: Family;
  body: Family;
  mono: Family;
}

/** An installed family by name, with the styles it lacks taken from the nearest it has. */
function installed(name: string): Family | undefined {
  const usable = (f: Font | undefined): Font | undefined => (f?.embeddingAllowed ? f : undefined);
  const regular = usable(findSystemFont(name));
  if (!regular) return undefined;
  const bold = usable(findSystemFont(name, { bold: true })) ?? regular;
  const italic = usable(findSystemFont(name, { italic: true })) ?? regular;
  return { regular, bold, italic, boldItalic: usable(findSystemFont(name, { bold: true, italic: true })) ?? bold };
}

const single = (f: Font): Family => ({ regular: f, bold: f, italic: f, boldItalic: f });

const resolved = new WeakMap<Brand, Faces>();

/**
 * The brand's faces, found once per brand. `policy` says which folders font files may come from;
 * without it (a scene made elsewhere) only parsed, installed and bundled faces are used.
 */
export function facesOf(brand: Brand, policy?: ImagePolicy, diagnostics?: Diagnostics): Faces {
  const known = resolved.get(brand);
  if (known) return known;
  const base = theme("modern");
  // The brand loader parses font files itself and hands the faces over here.
  const parsed = (brand.fonts as { families?: { heading?: Family; body?: Family; mono?: Family } }).families;
  const files = (value: unknown): Family | undefined => {
    if (value === undefined || value === null || value === "" || !policy) return undefined;
    const t = withDocumentFonts(base, { sansfont: value }, policy, diagnostics ?? new Diagnostics());
    return t.sans === base.sans ? undefined : t.sans;
  };
  const names = brand.fonts.names;
  const body = parsed?.body ?? files(brand.fonts.body) ?? installed(names.body) ?? base.sans;
  const heading = parsed?.heading ?? files(brand.fonts.heading) ?? installed(names.heading) ?? body;
  const mono = parsed?.mono ?? files(brand.fonts.mono) ?? installed(names.mono) ?? single(base.mono);
  const faces = { heading, body, mono };
  resolved.set(brand, faces);
  return faces;
}

const LAST_RESORT = ["Main", "AMS", "SansSerif"] as const;

/** A character's font when the chosen face lacks it: an installed one, then the bundled ones. */
function fallback(bold: boolean, italic: boolean): (cp: number) => Font | undefined {
  const system = resolver({ bold, italic, sans: true });
  return (cp) => {
    const f = system(cp);
    if (f) return f;
    for (const family of LAST_RESORT) {
      const b = bundledFont(family, "Regular");
      if (b.glyphForCodePoint(cp)) return b;
    }
    return undefined;
  };
}

const fallbacks = new Map<string, (cp: number) => Font | undefined>();

/** The face and shaping options for a run. */
export function faceStyle(faces: Faces, role: FaceRole, bold: boolean, italic: boolean, size: number, onMissing?: (cp: number) => void): TextStyle {
  const fam = faces[role];
  const font = bold ? (italic ? fam.boldItalic : fam.bold) : italic ? fam.italic : fam.regular;
  const key = `${bold}|${italic}`;
  let resolve = fallbacks.get(key);
  if (!resolve) fallbacks.set(key, (resolve = fallback(bold, italic)));
  // Ligatures off in code, where "fi" must stay two characters wide.
  return { fonts: font, size, resolve, frenchSpacing: true, onMissing, ligatures: role !== "mono" };
}
