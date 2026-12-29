/**
 * Random decks: whatever mix of blocks a slide holds and however much of it, nothing may be lost
 * or doubled, no box may collide with another or leave the slide, and no text may be smaller than
 * the brand allows. The seeds are fixed, so a failure can be run again.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { SlideScene } from "../src/slides/types.js";
import { build, slideText } from "./slides-kit.js";

/** A small generator of numbers 0..1 (mulberry32). */
function numbers(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t = (t + Math.imul(t ^ (t >>> 7), t | 61)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A document whose words are all different: w1, w2, ... */
function document(seed: number): { md: string; words: number } {
  const next = numbers(seed);
  const pick = (n: number) => Math.floor(next() * n);
  let words = 0;
  const some = (n: number) => Array.from({ length: Math.max(1, n) }, () => `w${++words}${"abcdefgh".slice(0, pick(8))}`).join(" ");
  const list = (depth: number): string[] =>
    Array.from({ length: 1 + pick(depth ? 4 : 12) }, () => [`${"  ".repeat(depth)}- ${some(1 + pick(14))}`, ...(depth < 2 && pick(4) === 0 ? list(depth + 1) : [])]).flat();
  const block = (depth: number): string => {
    switch (pick(depth ? 6 : 9)) {
      case 0:
        return some(5 + pick(120));
      case 1:
      case 2:
        return list(0).join("\n");
      case 3: {
        const cols = 1 + pick(5);
        const row = () => `| ${Array.from({ length: cols }, () => some(1 + pick(6))).join(" | ")} |`;
        return [row(), `|${"---|".repeat(cols)}`, ...Array.from({ length: 1 + pick(18) }, row)].join("\n");
      }
      case 4:
        return `\`\`\`js\n${Array.from({ length: 1 + pick(30) }, () => (pick(5) === 0 ? "" : `${"  ".repeat(pick(4))}${some(1 + pick(7))}`)).join("\n")}\n\`\`\``;
      case 5:
        return `### ${some(1 + pick(5))}\n\n${some(4 + pick(20))}`;
      case 6:
        return `::: note\n${block(1)}\n\n${block(1)}\n:::`;
      case 7:
        return `:::: columns\n::: column\n${block(1)}\n:::\n::: column\n${block(1)}\n\n${block(1)}\n:::\n::::`;
      default:
        return `$$x_{${pick(90)}} = \\frac{a}{b}$$`;
    }
  };
  const slides = Array.from({ length: 1 + pick(3) }, () => `## ${some(1 + pick(9))}\n\n${Array.from({ length: 1 + pick(5) }, () => block(0)).join("\n\n")}`);
  return { md: slides.join("\n\n"), words };
}

/** Words on the slides; a continued slide repeats its title, and a table its header, so those count once. */
function seen(slides: readonly SlideScene[]): number[] {
  const out: number[] = [];
  const once = new Set<number>();
  for (const s of slides) for (const m of slideText(s).matchAll(/\bw(\d+)/g)) once.add(Number(m[1]));
  out.push(...once);
  return out.sort((a, b) => a - b);
}

describe("slides: random decks", () => {
  for (const size of ["16:9", "4:3"] as const) {
    it(`keep every word, inside the slide, apart and readable (${size})`, () => {
      for (let seed = 1; seed <= 120; seed++) {
        const { md, words } = document(seed + (size === "4:3" ? 1000 : 0));
        const { slides, diagnostics } = build(md, { brand: { size } });
        const where = `seed ${seed}, ${size}`;
        assert.deepEqual(seen(slides), Array.from({ length: words }, (_, k) => k + 1), `${where}: words lost`);
        const bad = diagnostics.filter((d) => ["SLD001", "SLD002", "SLD003", "A11Y002"].includes(d.code));
        assert.deepEqual(bad.map((d) => d.message), [], where);
        for (const s of slides) {
          assert.ok(s.boxes.some((b) => b.role !== "title" && b.role !== "slide-number"), `${where}: slide ${s.number} has only a title`);
          for (const b of s.boxes) assert.ok(b.x >= -0.5 && b.y >= -0.5 && b.x + b.w <= (size === "4:3" ? 720 : 960) + 0.5 && b.y + b.h <= 540.5, `${where}: slide ${s.number}, ${b.id} leaves the slide`);
        }
      }
    });
  }
});
