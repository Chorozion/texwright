/**
 * The numbers Word gives to list items and headings: definitions, levels,
 * restarts and start values (numbering.xml), counted the way Word counts.
 * It knows nothing about lists as such; src/parse/docx/blocks.ts groups
 * numbered paragraphs into them.
 *
 * sx! Definitions may refer to each other in circles; every chain is cut.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import { attr, kid, kids } from "../../ooxml/package.js";
import type { XmlElement } from "../../svg/xml.js";
import { readParaProps } from "./styles.js";

export interface NumberLevel {
  /** "decimal", "bullet", "lowerLetter", "none", ... */
  format: string;
  /** "%1.", "(%2)", or the bullet. */
  text: string;
  start: number;
  /** False for a level that counts on when a higher one moves (lvlRestart 0). */
  restarts: boolean;
  left?: number;
}

interface Definition {
  levels: (NumberLevel | undefined)[];
  /** The numbering style this one stands for. */
  link?: string;
}

interface Instance {
  abstract: string;
  overrides: Map<number, { start?: number; level?: NumberLevel }>;
}

function levelOf(e: XmlElement): NumberLevel {
  const start = Number(attr(kid(e, "start"), "val") ?? 0);
  // Google Docs and Word write rare formats behind mc:AlternateContent; the fallback is the readable one.
  const fmt = kid(e, "numFmt") ?? kid(e, "AlternateContent", "Fallback", "numFmt");
  return {
    format: attr(fmt, "val") ?? "decimal",
    text: (attr(kid(e, "lvlText"), "val") ?? "").slice(0, 100),
    start: Number.isInteger(start) && start >= 0 && start <= 0x7fffffff ? start : 0,
    restarts: attr(kid(e, "lvlRestart"), "val") !== "0",
    left: readParaProps(kid(e, "pPr")).left,
  };
}

const levelNumber = (e: XmlElement): number => {
  const n = Number(attr(e, "ilvl"));
  return Number.isInteger(n) && n >= 0 && n <= 8 ? n : 0;
};

export class Numbering {
  private readonly definitions = new Map<string, Definition>();
  private readonly instances = new Map<string, Instance>();
  private readonly counts = new Map<string, (number | undefined)[]>();
  private readonly started = new Set<string>();

  /** `styleNumber` gives the numId a numbering style names. */
  constructor(
    root: XmlElement | undefined,
    private readonly styleNumber: (style: string) => string | undefined,
  ) {
    for (const e of kids(root)) {
      const name = e.name.slice(e.name.indexOf(":") + 1);
      if (name === "abstractNum") {
        const id = attr(e, "abstractNumId") ?? "";
        const levels: Definition["levels"] = [];
        for (const l of kids(e, "lvl")) levels[levelNumber(l)] = levelOf(l);
        this.definitions.set(id, { levels, link: attr(kid(e, "numStyleLink"), "val") });
      } else if (name === "num") {
        const overrides: Instance["overrides"] = new Map();
        for (const o of kids(e, "lvlOverride")) {
          const start = attr(kid(o, "startOverride"), "val");
          const own = kid(o, "lvl");
          overrides.set(levelNumber(o), { ...(start !== undefined && Number.isInteger(Number(start)) ? { start: Number(start) } : {}), ...(own ? { level: levelOf(own) } : {}) });
        }
        this.instances.set(attr(e, "numId") ?? "", { abstract: attr(kid(e, "abstractNumId"), "val") ?? "", overrides });
      }
    }
  }

  private find(num: string): { key: string; def: Definition; inst: Instance } | undefined {
    const inst = this.instances.get(num);
    if (!inst) return undefined;
    let key = inst.abstract;
    let def = this.definitions.get(key);
    for (let k = 0; def?.link && !def.levels.length && k < 8; k++) {
      const next = this.instances.get(this.styleNumber(def.link) ?? "");
      if (!next) break;
      key = next.abstract;
      def = this.definitions.get(key);
    }
    return def && { key, def, inst };
  }

  /** What a level looks like; undefined for a number that is not defined (or 0, "no number"). */
  level(num: string | undefined, level: number): NumberLevel | undefined {
    if (num === undefined || num === "0") return undefined;
    const f = this.find(num);
    return f && (f.inst.overrides.get(level)?.level ?? f.def.levels[level]);
  }

  /** Counts one paragraph and returns its number. */
  next(num: string, level: number): number {
    const f = this.find(num);
    if (!f) return 1;
    let counts = this.counts.get(f.key);
    if (!counts) this.counts.set(f.key, (counts = []));
    const start = (l: number) => f.inst.overrides.get(l)?.start ?? f.inst.overrides.get(l)?.level?.start ?? f.def.levels[l]?.start ?? 1;
    const first = `${num}:${level}`;
    if (!this.started.has(first)) {
      this.started.add(first);
      if (f.inst.overrides.get(level)?.start !== undefined) counts[level] = undefined;
    }
    const n = counts[level] === undefined ? start(level) : counts[level]! + 1;
    counts[level] = n;
    for (let l = 0; l < level; l++) counts[l] ??= start(l);
    for (let l = level + 1; l < 9; l++) if (f.def.levels[l]?.restarts !== false) counts[l] = undefined;
    return n;
  }
}
