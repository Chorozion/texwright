/**
 * A document tree as far as a Word file can hold it, for comparing what was
 * written to one with what is read back. Everything this leaves out is a
 * known difference of the loop tree -> Word -> tree:
 *
 *   - bold in italic and italic in bold are one look; text is compared as runs with marks
 *   - formulas are compared as the equations Word stores, not as TeX
 *   - Plain and Para, a left-aligned and an unaligned column, heading levels against the highest
 *   - pictures get a size and lose their address; draw the diagrams of both trees first
 *   - speaker notes, raw HTML
 *   - ids that no label or link asks for
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */
import { type Block, type Document, type Inline, plainText, walkBlocks } from "../src/ast.js";
import type { ChartSpec } from "../src/chart.js";
import { Diagnostics } from "../src/diagnostics.js";
import { omml, ommlDisplay } from "../src/math/omml.js";

type Json = Record<string, unknown>;

export function asWord(doc: Document): unknown {
  const macros = doc.meta.macros ?? {};
  let top = 6;
  walkBlocks(doc.blocks, (b) => {
    if (b.t === "Heading") top = Math.min(top, b.level);
  });
  // Numbering that no heading takes part in is no numbering.
  let counted = false;
  walkBlocks(doc.blocks, (b) => {
    if (b.t === "Heading" && b.numbered && !b.attr?.classes?.includes("unlisted")) counted = !!doc.meta.numberSections;
  });
  const equation = (tex: string, display: boolean): string => {
    const o = { display, macros: { ...macros }, diagnostics: new Diagnostics() };
    const clean = tex.replace(/\\label\s*\{[^}]*\}|\\(nonumber|notag)\b/g, "").trim();
    let x: string | undefined;
    try {
      x = display ? ommlDisplay(clean, o)?.math : omml(clean, o);
    } catch {
      x = undefined;
    }
    // A pair of parentheses is one element or two characters; both are the same equation.
    const plain = x
      ?.replace(/<m:d>(?:<m:dPr>.*?<\/m:dPr>)?/g, (m) => /begChr m:val="([^"]*)"/.exec(m)?.[1] ?? "(")
      .replace(/<m:ctrlPr>.*?<\/m:ctrlPr>|<[^>]*>|\s|[\u2000-\u200b\u205f\u00a0()[\]{}|\u2016\u2223\u2225\u27e8\u27e9\u2308-\u230b]/g, "");
    return plain ?? clean.replace(/\s+/g, " ");
  };

  let inTable = false;
  const runs = (list: Inline[], marks: string[] = []): Json[] => {
    const out: Json[] = [];
    const add = (r: Json) => {
      const last = out[out.length - 1];
      if (last && "text" in last && "text" in r && last.m === r.m && last.link === r.link) last.text = `${String(last.text)}${String(r.text)}`;
      else if (last && "math" in last && "math" in r) last.math = `${String(last.math)}${String(r.math)}`;
      else out.push(r);
    };
    // Table text is small already.
    const m = (more: string[] = []) => [...new Set([...marks, ...more])].filter((x) => !inTable || x !== "size-small").sort().join(" ");
    for (const i of list) {
      const nest = (...more: string[]) => runs((i as { content: Inline[] }).content, [...marks, ...more]).forEach(add);
      switch (i.t) {
        case "Text":
          if (i.text) add({ m: m(), text: i.text });
          break;
        case "SoftBreak":
          add({ m: m(), text: " " });
          break;
        case "Code":
          add({ m: m(["code"]), text: i.text.replace(/\n/g, " ") });
          break;
        case "Emph":
          // Emphasis inside emphasis is upright.
          if (marks.includes("Emph")) runs(i.content, marks.filter((x) => x !== "Emph")).forEach(add);
          else nest("Emph");
          break;
        case "Strong":
        case "Underline":
        case "Strike":
        case "SmallCaps":
          nest(i.t);
          break;
        case "Superscript":
        case "Subscript":
          runs(i.content, [...marks.filter((x) => !/script$/.test(x)), i.t]).forEach(add);
          break;
        case "Span": {
          const a = i.attr;
          if (a.classes?.includes("noindent")) break;
          if (a.classes?.some((c) => /^(rule|hfill|hrulefill|dotfill|numpages)$/.test(c))) add({ m: "", node: a.classes[0] });
          else if (a.classes?.includes("smallcaps")) nest("SmallCaps");
          else {
            if (a.id && !i.content.length) break;
            nest(...(a.classes ?? []).filter((c) => /^(mark|size-)/.test(c)), ...(a.attrs?.color ? [a.attrs.color.toLowerCase()] : []), ...(a.attrs?.lang ? [`lang ${a.attrs.lang}`] : []));
          }
          break;
        }
        case "Link":
          runs(i.content).forEach((r) => add({ ...r, m: [...new Set([...marks, ...String(r.m).split(" ").filter(Boolean)])].sort().join(" "), link: i.url.replace(/^(https?:\/\/[^/]+)\/$/, "$1"), ...(i.title ? { title: i.title } : {}) }));
          break;
        case "Math":
          add({ m: "", math: equation(i.tex, false) });
          break;
        case "Image":
          if (i.attr?.attrs?.chart) add({ m: "", chart: chart(i.attr.attrs.chart) });
          else add({ m: "", image: plainText(i.alt).replace(/\\[A-Za-z]+|[^\p{L}\p{N}]/gu, ""), ...(i.title ? { title: i.title } : {}) });
          break;
        case "Note":
          if (i.blocks.length) add({ m: "", note: blocks(i.blocks) });
          break;
        case "LineBreak":
          add({ m: "", node: "break" });
          break;
        case "Ref":
          add({ m: "", ref: i.label, style: i.style });
          break;
        case "Cite":
          if (i.mode !== "nocite") add({ m: "", cite: JSON.parse(JSON.stringify(i.items)) as unknown, mode: i.mode });
          break;
        case "RawInline":
          if (i.format === "latex") add({ m: m(["code"]), text: i.text });
          else if (/^<br/.test(i.text)) add({ m: "", node: "break" });
          break;
      }
    }
    if (!marks.length) {
      // Blanks show no bold, and none at the ends show at all.
      const joined: Json[] = [];
      for (const r of out) {
        if ("text" in r && !/code/.test(String(r.m)) && r.link === undefined) {
          const parts = String(r.text).replace(/ {2,}/g, " ").split(/(^ | $)/).filter(Boolean);
          for (const p of parts) joined.push({ ...r, text: p, ...(p === " " ? { m: "" } : {}) });
        } else joined.push(r);
      }
      const final: Json[] = [];
      for (const r of joined) {
        const last = final[final.length - 1];
        if (last && "text" in last && "text" in r && last.m === r.m && last.link === r.link) last.text = `${String(last.text)}${String(r.text)}`.replace(/ {2,}/g, " ");
        else final.push({ ...r });
      }
      while (final[0]?.text === " " || final[0]?.node === "break") final.shift();
      while (final[final.length - 1]?.text === " " || final[final.length - 1]?.node === "break") final.pop();
      if (typeof final[0]?.text === "string") final[0].text = final[0].text.trimStart();
      const last = final[final.length - 1];
      if (typeof last?.text === "string") last.text = last.text.trimEnd();
      return final;
    }
    return out;
  };

  const chart = (json: string): unknown => {
    const s = JSON.parse(json) as ChartSpec;
    return { ...s, series: s.series.map((x, k) => ({ ...x, name: x.name || `Series ${k + 1}`, color: undefined })), legend: undefined, format: undefined, labels: undefined, title: s.title };
  };

  const block = (b: Block): Json[] => {
    const label = "label" in b && b.label !== undefined ? { label: b.label } : {};
    switch (b.t) {
      case "Heading":
        return [{ t: "Heading", level: b.level - top + 1, numbered: !counted || b.numbered, text: runs(b.content).map((r) => ({ ...r, m: String(r.m).replace(/\bStrong ?/, "").trim() })), ...label, ...(b.attr?.classes?.includes("unlisted") ? { unlisted: true } : {}) }];
      case "Para":
      case "Plain": {
        const text = runs(b.content);
        return text.length ? [{ t: "Para", text }] : [];
      }
      case "MathBlock": {
        const env = b.env && !/^equation/.test(b.env) ? b.env.replace(/\*$/, "") : undefined;
        const body = env ? `\\begin{${env}*}${b.tex}\\end{${env}*}` : b.tex;
        const labels = [b.label, ...[...b.tex.matchAll(/\\label\s*\{([^}]*)\}/g)].map((m) => m[1])].filter((x): x is string => x !== undefined);
        return [{ t: "MathBlock", numbered: b.numbered && !(env && b.tex.split("\\\\").every((l) => /\\(nonumber|notag)\b/.test(l))), math: equation(body.replace(/\\tag\*?\s*\{[^}]*\}/g, ""), true), labels: [...new Set(labels)] }];
      }
      case "CodeBlock": {
        const a = b.attr;
        const what = { ...(a?.id ? { label: a.id } : {}), ...(a?.attrs?.caption ? { caption: a.attrs.caption } : {}) };
        return [{ t: "CodeBlock", text: b.text.replace(/\n$/, ""), ...(b.lang ? { lang: b.lang.toLowerCase() } : {}), ...what }];
      }
      case "List":
        return [
          {
            t: "List",
            ordered: b.ordered,
            start: b.ordered ? (b.start ?? 1) : 1,
            style: b.style ?? "decimal",
            delim: b.delim ?? ".",
            tight: b.tight,
            ...(b.task?.some((x) => x !== null && x !== undefined) ? { task: b.items.map((_, k) => b.task?.[k] ?? null) } : {}),
            items: b.items.map(blocks),
          },
        ];
      case "BlockQuote":
        return [{ t: "BlockQuote", blocks: blocks(b.blocks) }];
      case "DefList":
        return [{ t: "DefList", items: b.items.map((it) => ({ term: runs(it.term).map((r) => ({ ...r, m: String(r.m).replace(/\bStrong ?/, "").trim() })), defs: it.defs.map(blocks) })) }];
      case "Table": {
        const n = Math.max(b.align.length, 1);
        inTable = true;
        const row = (cells: typeof b.head) => cells.map((r) => r.map((c) => ({ text: runs(c.content), span: c.colspan ?? 1, rows: c.rowspan ?? 1 })));
        const head = row(b.head).map((r) => r.map((c) => ({ ...c, text: c.text.map((x) => (b.plainHead ? x : { ...x, m: String(x.m).replace(/\bStrong ?/, "").trim() })) })));
        const [body, foot] = [row(b.body), row(b.foot ?? [])];
        inTable = false;
        return [{ t: "Table", ...label, caption: runs(b.caption ?? []), align: Array.from({ length: n }, (_, k) => (b.align[k] === "left" ? null : (b.align[k] ?? null))), head, body, foot, rules: b.rules ?? [] }];
      }
      case "Figure": {
        const inner = blocks(b.content);
        return [{ t: "Figure", ...label, numbered: b.numbered && !!b.caption?.length, caption: runs(b.caption ?? []), content: inner, ...(b.attr?.classes?.includes("algorithm") ? { algorithm: true } : {}) }];
      }
      case "Div": {
        const c = b.attr.classes ?? [];
        // Speaker notes are not part of the text.
        if (c.includes("notes")) return [];
        if (!c.length) return blocks(b.blocks);
        if (c.includes("hrule") && !b.blocks.length) return [{ t: "HorizontalRule" }];
        const title = b.attr.attrs?.title;
        return [{ t: "Div", classes: c, ...(title !== undefined && title.toLowerCase() !== c[0] ? { title } : {}), ...(b.attr.attrs?.level ? { level: b.attr.attrs.level } : {}), ...(b.attr.attrs?.numbered ? { numbered: b.attr.attrs.numbered } : {}), blocks: blocks(b.blocks) }];
      }
      case "Theorem":
        return [{ t: "Theorem", kind: b.kind, name: b.name ?? b.kind.charAt(0).toUpperCase() + b.kind.slice(1), title: runs(b.title ?? []), numbered: b.numbered, ...label, blocks: blocks(b.blocks) }];
      case "RawBlock":
        return b.format === "html" ? [] : [{ t: "RawBlock", text: b.text.trim() }];
      case "Bibliography":
        // Read from the .bib file once, written out in the Word file.
        return [];
      default:
        return [{ t: b.t }];
    }
  };
  const blocks = (list: Block[]): Json[] => {
    const out = list.flatMap(block);
    // Nothing can be told apart in two quotations without anything between them.
    return out.filter((b, k) => !(b.t === "PageBreak" && (out[k + 1] === undefined || out[k + 1]!.t === "PageBreak")));
  };
  const m = doc.meta;
  const top0 = doc.blocks[0]?.t === "TOC";
  return {
    title: runs(m.title ?? []),
    pageTitle: m.title ? undefined : m.pageTitle,
    subtitle: runs(m.subtitle ?? []),
    author: (m.author ?? []).map((a) => runs(a)),
    date: runs(m.date ?? []),
    abstract: blocks(m.abstract ?? []),
    keywords: m.keywords ?? [],
    lang: m.lang ?? "en",
    // Contents at the start are the same by either way of asking for them.
    toc: !!m.toc || top0,
    blocks: blocks(top0 ? doc.blocks.slice(1) : doc.blocks),
  };
}
