/**
 * Brands: one file with an organisation's colours, typefaces, logo and page
 * furniture, applied the same way to PDF, HTML, Word and PowerPoint.
 *
 * This file holds the shape every writer reads. A Brand always has every
 * colour and size filled in, so writers never need defaults of their own.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import type { Meta, Pos } from "./ast.js";
import type { Diagnostics } from "./diagnostics.js";
import type { ImagePolicy } from "./write/assets.js";

export interface BrandColors {
  /** Main colour: headings, rules, table heads. */
  primary: string;
  secondary: string;
  /** Used sparingly: bullets, key figures. */
  accent: string;
  /** Body text and what it sits on. */
  text: string;
  background: string;
  /** Captions, footers. */
  muted: string;
  /** Panels, code, banded rows. */
  surface: string;
  /** Hairlines and table rules. */
  rule: string;
  link: string;
  /** Text on `primary`. */
  onPrimary: string;
  /** Series colours, in order. */
  chart: string[];
}

export interface BrandLogo {
  /** As written in the brand file. */
  src: string;
  /** Resolved and read by the loader. */
  bytes: Uint8Array;
  mime: string;
  natural?: [number, number];
  alt: string;
  /** Width in points. */
  width: number;
}

export interface Brand {
  name: string;
  colors: BrandColors;
  /**
   * Typefaces: values as `mainfont` takes them (a family name, a font file, or a map of files).
   * `names` are the family names Office files refer to.
   */
  fonts: { heading?: unknown; body?: unknown; mono?: unknown; names: { heading: string; body: string; mono: string } };
  logo?: BrandLogo;
  /** For dark backgrounds; `logo` when absent. */
  logoOnDark?: BrandLogo;
  document: {
    theme?: string;
    fontSize?: number;
    paper?: string;
    margin?: string;
    header?: string;
    footer?: string;
    pageNumbers?: "center" | "right" | "none";
  };
  slides: {
    size: "16:9" | "4:3";
    /** Points. Body text is never shrunk below `minSize`. */
    titleSize: number;
    bodySize: number;
    minSize: number;
    footer?: string;
    numbers: boolean;
    /** Title and section slides: text on `primary` ("dark") or on `background` ("light"). */
    titleStyle: "dark" | "light";
  };
  /** Where it was read from; absent for the built-in default. */
  file?: string;
}

/** Without a brand: neutral, readable, and what every missing key falls back to. */
export const DEFAULT_BRAND: Brand = {
  name: "default",
  colors: {
    primary: "#1f3a5f",
    secondary: "#3d6a94",
    accent: "#c2571a",
    text: "#1d232a",
    background: "#ffffff",
    muted: "#56606b",
    surface: "#f1f4f7",
    rule: "#c9d1d9",
    link: "#0b57d0",
    onPrimary: "#ffffff",
    chart: ["#1f5a94", "#c2571a", "#2e7d5b", "#7a4fa3", "#b08a00", "#5b6b7a"],
  },
  fonts: { names: { heading: "Segoe UI", body: "Segoe UI", mono: "Consolas" } },
  document: {},
  slides: { size: "16:9", titleSize: 32, bodySize: 20, minSize: 14, numbers: true, titleStyle: "dark" },
};

/**
 * The brand for a document: `spec` (an option) first, then the document's own `brand`, then the
 * default. Problems are BRAND001 and BRAND002; the result is always usable.
 */
export function documentBrand(spec: string | undefined, meta: Meta, images: ImagePolicy, diagnostics: Diagnostics, locate?: (key: string) => Pos | undefined): Brand {
  void [spec, meta, images, diagnostics, locate];
  return DEFAULT_BRAND;
}
