/**
 * Raw HTML that only places things, for outputs that do not run HTML:
 * `<div align="center">` with its `</div>`, `<center>`, `<p align="right">`.
 * The blocks between the tags go into the div they mean. Other HTML is left
 * as it is, and so are tags that never close.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import type { Block, Document } from "../ast.js";

const OPEN = /^\s*<(div|p|center|section)\b([^<>]*)>/i;
const CLASS: Readonly<Record<string, string>> = { center: "center", right: "flushright", left: "flushleft" };

/** Where an opening tag puts what it holds, or undefined when it does not say. */
function sideOf(tag: string, attrs: string): string | undefined {
  if (/^center$/i.test(tag)) return "center";
  const side = /\balign\s*=\s*["']?(center|right|left)\b/i.exec(attrs)?.[1] ?? /\btext-align\s*:\s*(center|right|left)\b/i.exec(attrs)?.[1];
  return side ? CLASS[side.toLowerCase()] : undefined;
}

export function placeHtml(doc: Document): void {
  const inside = (blocks: Block[]): Block[] => {
    if (!blocks.some((b) => b.t === "RawBlock" && b.format === "html")) return blocks;
    const out: Block[] = [];
    // The open tags around the block being looked at; only those that place something are kept as a div.
    const open: { tag: string; side?: string; at: number }[] = [];
    for (const b of blocks) {
      if (b.t !== "RawBlock" || b.format !== "html") {
        out.push(b);
        continue;
      }
      const m = OPEN.exec(b.text);
      const tag = m?.[1]!.toLowerCase();
      const side = m ? sideOf(tag!, m[2]!) : undefined;
      const rest = m ? b.text.slice(m[0].length).trim() : "";
      const close = /^\s*<\/(div|p|center|section)\s*>\s*$/i.exec(b.text)?.[1]!.toLowerCase();
      if (m && !rest) open.push({ tag: tag!, side, at: out.push(b) - 1 });
      else if (m && side && rest.toLowerCase().endsWith(`</${tag}>`)) out.push({ t: "Div", attr: { classes: [side] }, blocks: [b], pos: b.pos });
      else if (close && open[open.length - 1]?.tag === close) {
        const o = open.pop()!;
        if (o.side) out.push({ t: "Div", attr: { classes: [o.side] }, blocks: out.splice(o.at).slice(1), pos: b.pos });
        else out.push(b);
      } else out.push(b);
    }
    return out;
  };
  const walk = (blocks: Block[]): Block[] => {
    for (const b of blocks) {
      if (b.t === "Div" || b.t === "BlockQuote" || b.t === "Theorem") b.blocks = walk(b.blocks);
      else if (b.t === "List") b.items = b.items.map(walk);
    }
    return inside(blocks);
  };
  doc.blocks = walk(doc.blocks);
}
