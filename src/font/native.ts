/**
 * The font code written in Rust (native/), run as WebAssembly: glyph bounds,
 * outlines and CFF subsetting. One file serves every system.
 *
 * It gives exactly what cff.ts and cffsubset.ts give, or nothing: a missing
 * file, a runtime without WebAssembly, a damaged font or a failure inside the
 * module all mean the TypeScript does the work and words the error. After a
 * failure inside the module it is not used again in this process.
 * TEXWRIGHT_NATIVE=off turns it off.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { PathCommand } from "../layout/types.js";
import type { GlyphBox } from "./glyf.js";

interface Exports {
  memory: { readonly buffer: ArrayBuffer };
  tw_alloc(len: number): number;
  tw_out(): number;
  tw_numbers(): number;
  tw_cff_open(ptr: number, len: number, cff2: number, unitsPerEm: number): number;
  tw_cff_close(table: number): void;
  tw_cff_glyphs(table: number): number;
  tw_cff_bounds(table: number, gid: number): number;
  tw_cff_outline(table: number, gid: number): number;
  tw_cff_subset(table: number, ids: number, len: number): number;
}

/** The part of the WebAssembly API used here (Node's types leave it out). */
interface Wasm {
  Module: new (bytes: Uint8Array) => object;
  Instance: new (module: object, imports: object) => { exports: unknown };
}

const here = dirname(fileURLToPath(import.meta.url));
let loaded: Exports | null | undefined;
let on = process.env.TEXWRIGHT_NATIVE !== "off";

/** Turns the Rust code on or off for this process, for comparisons; gives whether it is usable. */
export function useNative(yes: boolean): boolean {
  on = yes;
  return !!rust();
}

function rust(): Exports | null {
  if (!on) return null;
  if (loaded === undefined) {
    loaded = null;
    const wasm = (globalThis as { WebAssembly?: Wasm }).WebAssembly;
    // From dist/src/font, where the bundle's modules also say they are, or from src/font.
    for (const up of ["../../..", "../.."]) {
      try {
        if (wasm) loaded = new wasm.Instance(new wasm.Module(readFileSync(join(here, up, "native", "texwright.wasm"))), {}).exports as Exports;
        break;
      } catch {
        // Not there, or not loadable: the TypeScript does the work.
      }
    }
  }
  return loaded;
}

/** Runs `f`; a trap inside the module ends its use in this process. */
function safely<T>(f: () => T): T | undefined {
  try {
    return f();
  } catch {
    loaded = null;
    return undefined;
  }
}

/** Copies bytes into the module's memory, which the call they go to frees. */
function give(x: Exports, bytes: Uint8Array): number {
  const p = x.tw_alloc(bytes.length);
  new Uint8Array(x.memory.buffer, p, bytes.length).set(bytes);
  return p;
}

const closing = new FinalizationRegistry<{ x: Exports; table: number }>(({ x, table }) => {
  if (x === loaded) safely(() => x.tw_cff_close(table));
});

export class NativeCff {
  constructor(
    private readonly x: Exports,
    private readonly table: number,
  ) {}

  private numbers(n: number): Float64Array {
    return new Float64Array(this.x.memory.buffer, this.x.tw_numbers(), n);
  }

  /** A glyph's bounds, null when it draws nothing, undefined when the TypeScript should look. */
  box(gid: number): GlyphBox | null | undefined {
    if (this.x !== loaded || !on) return undefined;
    return safely(() => {
      const n = this.x.tw_cff_bounds(this.table, gid);
      if (n < 0) return undefined;
      if (n === 0) return null;
      const [xMin, yMin, xMax, yMax] = this.numbers(4) as unknown as [number, number, number, number];
      return { xMin, yMin, xMax, yMax };
    });
  }

  /** A glyph's outline, every contour closed; undefined when the TypeScript should look. */
  outline(gid: number): PathCommand[] | undefined {
    if (this.x !== loaded || !on) return undefined;
    return safely(() => {
      const n = this.x.tw_cff_outline(this.table, gid);
      if (n < 0) return undefined;
      const v = n ? this.numbers(n) : [];
      const path: PathCommand[] = [];
      for (let i = 0; i < n; ) {
        const op = v[i++];
        if (op === 0) path.push(["M", v[i++], v[i++]]);
        else if (op === 1) path.push(["L", v[i++], v[i++]]);
        else if (op === 2) path.push(["C", v[i++], v[i++], v[i++], v[i++], v[i++], v[i++]]);
        else path.push(["Z"]);
      }
      return path;
    });
  }
}

/** Opens a CFF or CFF2 table; undefined when the TypeScript should read it. */
export function openCff(bytes: Uint8Array, cff2: boolean, unitsPerEm: number): NativeCff | undefined {
  const x = rust();
  if (!x) return undefined;
  return safely(() => {
    const table = x.tw_cff_open(give(x, bytes), bytes.length, cff2 ? 1 : 0, unitsPerEm);
    if (x.tw_cff_glyphs(table) < 0) {
      x.tw_cff_close(table);
      return undefined;
    }
    const cff = new NativeCff(x, table);
    closing.register(cff, { x, table });
    return cff;
  });
}

/** A CFF table cut down to the given glyphs, or undefined when the TypeScript should do it. */
export function nativeSubset(cff: Uint8Array, gids: readonly number[]): Uint8Array | undefined {
  const x = rust();
  if (!x || !gids.every((g) => Number.isInteger(g) && g >= 0 && g <= 0xffff)) return undefined;
  return safely(() => {
    const ids = new Uint8Array(4 * gids.length);
    const view = new DataView(ids.buffer);
    gids.forEach((g, i) => view.setUint32(4 * i, g, true));
    const table = x.tw_cff_open(give(x, cff), cff.length, 0, 1000);
    const n = x.tw_cff_subset(table, give(x, ids), ids.length);
    const out = n < 0 ? undefined : new Uint8Array(x.memory.buffer, x.tw_out(), n).slice();
    x.tw_cff_close(table);
    return out;
  });
}
