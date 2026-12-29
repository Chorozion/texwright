/**
 * Lists and heading numbers: `word/numbering.xml`. Every list format in the document has one
 * abstract definition with nine levels; every ordered list has an instance of its own that starts
 * where the source says, so lists never run on into each other. Headings share one multilevel
 * definition tied to the heading styles, and appendices have a second one with letters.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import type { Block } from "../../ast.js";
import { el } from "../xml.js";
import { pPr, rPr } from "./props.js";

type ListBlock = Extract<Block, { t: "List" }>;

const FORMATS: Record<NonNullable<ListBlock["style"]>, string> = {
  decimal: "decimal",
  "lower-alpha": "lowerLetter",
  "upper-alpha": "upperLetter",
  "lower-roman": "lowerRoman",
  "upper-roman": "upperRoman",
};
const BULLETS = ["\u2022", "\u25e6", "\u25aa"];

export interface HeadingPlan {
  /** Heading style number (1 to 6) of the first numbered level. */
  first: number;
  /** Text indent of each heading style, in twentieths of a point. */
  indent: number[];
}

interface Level {
  fmt: string;
  text: string;
  style?: string;
  left: number;
  hanging: number;
  run?: string;
  suffix?: string;
}

export class ListNumbering {
  private readonly abstracts: string[] = [];
  private readonly instances: string[] = [];
  private readonly byFormat = new Map<string, number>();
  private bullet: number | undefined;
  /** Instances of the heading and appendix numbering; 0 for none. */
  heading = 0;
  appendix = 0;

  /** `step` is the indent of one list level, in twentieths of a point. */
  constructor(
    private readonly step: number,
    /** In a file that has lists of its own: the first numbers free there. Its styles are not tied to ours then. */
    private readonly after?: { num: number; abstract: number },
  ) {}

  private abstract(levels: Level[], multi = "hybridMultilevel"): number {
    const id = this.abstracts.length + (this.after?.abstract ?? 0);
    // The nsid tells Word which definitions are the same list; it only has to differ between them.
    const nsid = (0x1a2b0000 + id * 0x101).toString(16).toUpperCase().padStart(8, "0");
    const xml = levels.map(
      (o, k) =>
        `<w:lvl w:ilvl="${k}"><w:start w:val="1"/>${el("w:numFmt", { "w:val": o.fmt })}` +
        `${o.style && !this.after ? el("w:pStyle", { "w:val": o.style }) : ""}${o.suffix ? el("w:suff", { "w:val": o.suffix }) : ""}` +
        `${el("w:lvlText", { "w:val": o.text })}<w:lvlJc w:val="left"/>${pPr({ left: o.left, hanging: o.hanging })}${o.run ?? ""}</w:lvl>`,
    );
    this.abstracts.push(`<w:abstractNum w:abstractNumId="${id}"><w:nsid w:val="${nsid}"/><w:multiLevelType w:val="${multi}"/>${xml.join("")}</w:abstractNum>`);
    return id;
  }

  private instance(abstract: number, override = ""): number {
    const id = this.instances.length + (this.after?.num ?? 1);
    this.instances.push(`<w:num w:numId="${id}"><w:abstractNumId w:val="${abstract}"/>${override}</w:num>`);
    return id;
  }

  /** The instance for bulleted lists (one for all: bullets have nothing to restart). */
  bullets(): number {
    return (this.bullet ??= this.instance(
      this.abstract(Array.from({ length: 9 }, (_, k) => ({ fmt: "bullet", text: BULLETS[k % 3]!, style: k ? undefined : "ListBullet", left: (k + 1) * this.step, hanging: this.step, run: rPr({ font: "Segoe UI Symbol" }) }))),
    ));
  }

  private format(style: ListBlock["style"], delim: ListBlock["delim"]): number {
    const key = `${style ?? "decimal"}|${delim ?? "."}`;
    let id = this.byFormat.get(key);
    if (id === undefined) {
      id = this.abstract(
        Array.from({ length: 9 }, (_, k) => ({
          fmt: FORMATS[style ?? "decimal"],
          text: delim === "()" ? `(%${k + 1})` : `%${k + 1}${delim ?? "."}`,
          style: key === "decimal|." && !k ? "ListNumber" : undefined,
          left: (k + 1) * this.step,
          hanging: this.step,
        })),
      );
      this.byFormat.set(key, id);
    }
    return id;
  }

  /** The instance the "List Number" style uses. */
  plain(): number {
    return this.instance(this.format("decimal", "."));
  }

  ordered(b: Pick<ListBlock, "style" | "delim" | "start">, level: number): number {
    const start = Math.max(0, Math.min(32767, Math.round(b.start ?? 1)));
    return this.instance(this.format(b.style, b.delim), `<w:lvlOverride w:ilvl="${level}"><w:startOverride w:val="${start}"/></w:lvlOverride>`);
  }

  headings(plan: HeadingPlan, appendix: boolean): void {
    const levels = (letters: boolean): Level[] =>
      Array.from({ length: 9 }, (_, k) => {
        const n = k + 1;
        if (n < plan.first || n > 6) return { fmt: "none", text: "", left: 0, hanging: 0, suffix: "nothing" };
        const text = Array.from({ length: n - plan.first + 1 }, (_, j) => `%${plan.first + j}`).join(".");
        const indent = plan.indent[k]!;
        return { fmt: letters && n === plan.first ? "upperLetter" : "decimal", text, style: letters ? undefined : `Heading${n}`, left: indent, hanging: indent };
      });
    this.heading = this.instance(this.abstract(levels(false), "multilevel"));
    if (appendix) this.appendix = this.instance(this.abstract(levels(true), "multilevel"));
  }

  /** The children of `<w:numbering>`: all definitions before all instances. */
  xml(): string {
    return this.definitions + this.uses;
  }

  get definitions(): string {
    return this.abstracts.join("");
  }

  get uses(): string {
    return this.instances.join("");
  }
}
