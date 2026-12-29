/**
 * Word output over whole documents: the benchmark corpus, the examples and the LaTeX stress set.
 * Every package must pass the checker, show the numbers Word would count, and hold every word the
 * HTML output has.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { convert } from "../src/index.js";
import { type Xml, checkDocx, checkFieldResults, isXml } from "./docx-validator.js";

function documents(): string[] {
  const files: string[] = [];
  for (const set of ["a", "b", "c", "d"]) {
    const dir = join("bench", "corpus", set);
    if (!existsSync(join(dir, "manifest.json"))) continue;
    for (const d of JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")) as { file: string }[]) files.push(join(dir, d.file));
  }
  files.push(join("examples", "diagrams", "diagrams.md"), join("examples", "latex", "article.tex"), join("examples", "showcase", "showcase.md"), join("examples", "brand", "report.md"));
  for (const f of readdirSync(join("test", "latex-stress"))) if (f.endsWith(".tex")) files.push(join("test", "latex-stress", f));
  return files;
}

// Upper case, since a sigma has two lower-case forms and "ß" none of its own.
const words = (s: string): string[] => s.normalize("NFKC").toUpperCase().match(/[\p{Ll}\p{Lu}\p{Lo}\p{N}]+/gu) ?? [];

/** The words a reader of the HTML sees. */
function htmlWords(html: string): string[] {
  const text = html
    .replace(/^[^]*?<body[^>]*>/, "")
    .replace(/<annotation[^>]*>[^]*?<\/annotation>/g, "")
    .replace(/<svg[^]*?<\/svg>/g, " ")
    .replace(/<[^>]+>/g, (m) => (/^<\/?(a|b|i|em|strong|span|code|u|s|mi|mo|mrow)\b/.test(m) ? "" : " "))
    .replace(/&(#x?[0-9a-f]+|\w+);/gi, (_, x: string) => ({ amp: "&", lt: "<", gt: ">", quot: '"' })[x] ?? (x[0] === "#" ? String.fromCodePoint(/^#x/i.test(x) ? parseInt(x.slice(2), 16) : Number(x.slice(1))) : " "));
  return words(text);
}

/** All letters and digits in the Word file's text, run together, with the numbers Word prints for notes and before paragraphs. */
function wordLetters(parts: (Xml | undefined)[], labels: string[]): string {
  let out = "";
  const visit = (n: Xml) => {
    for (const c of n.children) {
      if (!isXml(c)) out += n.name === "w:t" || n.name === "m:t" ? c : "";
      else if (c.name === "w:footnoteReference") out += c.attrs["w:id"];
      else if (c.name !== "w:instrText") visit(c);
    }
  };
  for (const p of parts) if (p) visit(p);
  return words(`${out} ${labels.join(" ")}`).join("");
}

describe("Word output over the corpus", () => {
  for (const file of documents()) {
    it(file.replace(/\\/g, "/"), async () => {
      const r = await convert({ input: file, to: "docx" });
      assert.ok(r.data instanceof Uint8Array, JSON.stringify(r.diagnostics.filter((d) => d.severity === "error")));
      const c = checkDocx(r.data);
      assert.deepEqual(c.problems, []);
      const counted = checkFieldResults(c);
      assert.deepEqual(counted.problems, []);
      const html = await convert({ input: file, to: "html" });
      const have = wordLetters(["document", "footnotes", "header1", "footer1"].map((n) => c.xml.get(`word/${n}.xml`)), counted.labels);
      assert.deepEqual([...new Set(htmlWords(html.data as string))].filter((w) => !have.includes(w)), []);
    });
  }
});
