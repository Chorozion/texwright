/**
 * Mistakes language models make in documents and that used to pass in silence or with a misleading
 * message: each is reported where it is, and where one edit settles it, the fix is right. Also the
 * reverse: correct documents that look similar raise nothing.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import type { Diagnostic } from "../src/diagnostics.js";
import { applyFixes } from "../src/fixes.js";
import { check, convert } from "../src/index.js";
import { jsonOffsets, jsonProblem } from "../src/util/jsonpos.js";

const tmp = mkdtempSync(join(tmpdir(), "texwright-mistakes-"));
after(() => rmSync(tmp, { recursive: true, force: true }));

type From = "markdown" | "latex" | "json";
const diagnose = (source: string, from: From): Diagnostic[] => check({ source, from }).diagnostics;
const latex = (body: string, preamble = "") => `\\documentclass{article}\n${preamble}\\begin{document}\n${body}\n\\end{document}`;

/** The mistake is reported with `code` at line:col; when `want` is given, the fix turns the source into it, clean. */
function reported(source: string, from: From, code: string, at: string, says: RegExp, want?: string): void {
  const ds = diagnose(source, from);
  const d = ds.find((x) => x.code === code && says.test(x.message));
  assert.ok(d, `expected ${code} ${says}; got ${ds.map((x) => `${x.code} ${x.message}`).join("; ") || "nothing"}`);
  assert.equal(`${d.line}:${d.col}`, at);
  assert.ok(d.hint, "says what to do");
  if (want === undefined) return;
  const fixes = ds.flatMap((x) => (x.fix ? [x.fix] : []));
  const fixed = applyFixes(source, fixes).text;
  assert.equal(fixed, want);
  assert.deepEqual(diagnose(fixed, from).filter((x) => x.severity !== "info").map((x) => `${x.code} ${x.message}`), []);
}

describe("text mangled on its way through JSON or a program string", () => {
  test("backslashes eaten by \\f, \\b and \\t come back", () => {
    reported("So $x = \frac{1}{2} + \beta \times 3$.", "markdown", "SRC001", "1:9", /form feed/, "So $x = \\frac{1}{2} + \\beta \\times 3$.");
  });
  test("a tab before an ordinary word is a tab", () => {
    assert.deepEqual(diagnose("- a\n\n\times are changing\n\nCosts are $x$.\n\n    a\text{x}\n", "markdown").filter((d) => d.code === "SRC001" && d.line !== 3), []);
    assert.deepEqual(diagnose("```\nprintf(\"\text{x}\frac\") $\n```\n", "markdown"), []);
  });
  test("doubled backslashes, in a formula and in a whole LaTeX document", () => {
    reported("So $\\\\alpha + \\\\frac{1}{2}$.", "markdown", "SRC001", "1:5", /\\alpha is doubled/, "So $\\alpha + \\frac{1}{2}$.");
    reported(latex("Hi \\textbf{x} $a \\le b$").replace(/\\/g, "\\\\"), "latex", "SRC001", "1:1", /documentclass is doubled/);
  });
  test("line breaks in formulas and tables are not doubled backslashes", () => {
    assert.deepEqual(diagnose("$$\\begin{aligned} a &= 1 \\\\\nb &= 2 \\\\ \\text{x} &= 3 \\\\[2pt] c &= 4\\end{aligned}$$", "markdown"), []);
    assert.deepEqual(diagnose(latex("\\begin{tabular}{l}a\\\\\\hline b\\\\ \\end{tabular}"), "latex"), []);
  });
  test("line breaks written out as \\n", () => reported("# Title\\n\\nText\\nwith more.\\n\\n## Next", "markdown", "SRC001", "1:8", /written out 5 times/));
});

describe("another format's habits", () => {
  test("a document inside a code fence", () => reported("Here it is:\n\n```markdown\n# Report\n\nText with $x$ and more of it.\n```\n", "markdown", "SRC001", "3:1", /inside a ```markdown/));
  test("a document that shows some Markdown is fine", () => assert.deepEqual(diagnose("# Syntax\n\nA heading is written like this, with a sign in front of it:\n\n```markdown\n# Report\n```\n", "markdown"), []));
  test("Markdown in LaTeX", () => {
    reported(latex("# Aims\n\nSome **bold** words."), "latex", "SRC001", "3:1", /"# Aims"/, latex("\\section{Aims}\n\nSome \\textbf{bold} words."));
    assert.deepEqual(diagnose(latex("Powers: 2**3 + 4**5. \\verb|**x**|\n\\begin{verbatim}\n# not a heading\n\\end{verbatim}"), "latex"), []);
  });
  test("front matter after something else", () => {
    reported("\n\n---\ntitle: A\n---\n\nText.", "markdown", "MD001", "3:1", /only at the very top/);
    assert.deepEqual(diagnose("Text.\n\n---\n\nMore: text.\n\n---\n", "markdown"), []);
  });
});

describe("Markdown that is silently shown as text", () => {
  test("a heading without its space; a hashtag is none", () => {
    reported("##Results\n\nText.", "markdown", "MD001", "1:1", /needs a space/, "## Results\n\nText.");
    assert.deepEqual(diagnose("#hashtag and #1 of 3\n\n#ff0000", "markdown"), []);
  });
  test("a table without its delimiter row", () => reported("| A | B |\n| 1 | 2 |\n| 3 | 4 |", "markdown", "TBL001", "1:1", /row of dashes/, "| A | B |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |"));
  test("a bar inside a formula in a table", () => reported("| A | B |\n| --- | --- |\n| $|x|$ | 2 |", "markdown", "TBL001", "3:1", /inside a formula/, "| A | B |\n| --- | --- |\n| $\\|x\\|$ | 2 |"));
  test("a formula with a space after its $; prices are left alone", () => {
    reported("Energy $ E = mc^2 $ here.", "markdown", "MD002", "1:8", /space after the \$/, "Energy $E = mc^2$ here.");
    assert.deepEqual(diagnose("From $ 5 to $ 10, or $5 and $10.", "markdown"), []);
  });
  test("a % that eats the rest of a formula", () => reported("About $50% of x$.", "markdown", "MATH001", "1:10", /"of x" is left out/, "About $50\\% of x$."));
  test("a code block that is never closed", () => {
    reported("# A\n\n```python\nx = 1\n\nMore.", "markdown", "MD001", "3:1", /never closed/);
    assert.deepEqual(diagnose("```\nx\n```\n\n~~~~ js\ny\n~~~~\n", "markdown"), []);
  });
  test("a code block that swallows the next one", () => {
    reported("# A\n\n```python\nx = 1\n\nMore *text*.\n\n```bash\nls\n```\n\nEnd.", "markdown", "MD001", "3:1", /not closed before the ```bash on line 8/);
    reported("> ```js\n> a\n>\n> ```js\n> b\n> ```\n", "markdown", "MD001", "1:1", /on line 4/);
    reported("Write it so:\n\n```markdown\nText.\n\n```python\nx\n```\n", "markdown", "MD001", "3:1", /ends too early: the ```python on line 6/);
    // A longer or a different fence is how code with fences in it is shown.
    assert.deepEqual(diagnose("Write it so:\n\n````markdown\n```python\nx\n```\n````\n\n~~~\n```js\n~~~\n", "markdown"), []);
  });
  test("an unclosed quote in front matter", () => reported('---\ntitle: "A\nauthor: Me\n---\n\nText.', "markdown", "YAML001", "2:8", /Unclosed/, '---\ntitle: "A"\nauthor: Me\n---\n\nText.'));
  test("an image name with spaces", () => {
    writeFileSync(join(tmp, "my file.svg"), '<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"><rect width="9" height="9"/></svg>');
    const source = "![A square](my file.svg)";
    const d = check({ source, from: "markdown", baseDir: tmp }).diagnostics;
    assert.deepEqual(d.map((x) => x.code), ["MD001"]);
    assert.equal(d[0]!.severity, "error");
    assert.deepEqual(check({ source: applyFixes(source, [d[0]!.fix!]).text, from: "markdown", baseDir: tmp }).diagnostics, []);
  });
});

describe("LaTeX that TeX would stop at", () => {
  test("a stray \\item, a table without columns, a parameter too many, a missing semicolon", () => {
    reported(latex("\\item One"), "latex", "LTX005", "3:1", /outside a list/);
    reported(latex("\\begin{tabular} a & b \\\\ \\end{tabular}"), "latex", "LTX005", "3:1", /column specification/);
    reported(latex("\\foo{x}", "\\newcommand{\\foo}[1]{#1#2}\n"), "latex", "LTX005", "2:1", /uses #2 but takes only 1 argument,/);
    reported(latex("\\begin{tikzpicture}\\draw (0,0) -- (1,1)\n\\draw (1,1) -- (2,0);\\end{tikzpicture}"), "latex", "TIKZ001", "3:20", /no ; at its end/);
  });
  test("the statement after a missing semicolon is still drawn", async () => {
    const draw = async (semi: string) => String((await convert({ source: latex(`\\begin{tikzpicture}\\draw (0,0) -- (1,1)${semi}\n\\draw (1,1) -- (2,0);\\end{tikzpicture}`), from: "latex", to: "html" })).data);
    assert.equal(((await draw("")).match(/<path /g) ?? []).length, ((await draw(";")).match(/<path /g) ?? []).length);
  });
  test("a math command in text says to use $", () => {
    const d = diagnose("The [ x = \\frac{1}{2} ] value.", "markdown").find((x) => x.code === "LTX001")!;
    assert.match(d.hint!, /between \$ signs/);
  });
  test("a far-fetched correction is never marked safe", () => {
    const d = diagnose(latex("A \\nwith b."), "latex").find((x) => x.code === "LTX001")!;
    assert.notEqual(d.fix?.safe, true);
  });
});

describe("JSON documents", () => {
  test("syntax errors have a place, plain words and a fix", () => {
    reported('{"blocks": [{"t": "HorizontalRule"},]}', "json", "JSON001", "1:36", /comma before the closing \]/, '{"blocks": [{"t": "HorizontalRule"}]}');
    reported('[{"t": "Para", "content": [{"t": "Math", "tex": "\\alpha"}]}]', "json", "JSON001", "1:50", /"\\alpha" in a string/, '[{"t": "Para", "content": [{"t": "Math", "tex": "\\\\alpha"}]}]');
    assert.match(jsonProblem('{"a": 1 "b": 2}')!.message, /comma is missing/);
    assert.match(jsonProblem("{'a': 1}")!.message, /double quotes/);
    assert.match(jsonProblem('{"a": [1, 2')!.message, /never closed/);
    assert.match(jsonProblem("")!.message, /empty/);
    assert.equal(jsonProblem('{"a": [1, -2.5e3, true, null, "\\u00e9\\n"]}'), undefined);
  });
  test("\\frac that JSON reads as a form feed", () => reported('[{"t": "Para", "content": [{"t": "Math", "tex": "\\frac{1}{2}"}]}]', "json", "SRC001", "1:50", /loses its backslash/, '[{"t": "Para", "content": [{"t": "Math", "tex": "\\\\frac{1}{2}"}]}]'));
  test("schema errors point at the value", () => {
    const source = '{\n  "blocks": [\n    {"t": "Para", "content": []},\n    {"t": "Paragraph", "content": []},\n    {"type": "Para", "content": []}\n  ]\n}';
    const ds = diagnose(source, "json");
    assert.deepEqual(ds.map((d) => `${d.line}:${d.col} ${d.hint}`), ['4:11 Did you mean "Para"?', '5:5 Rename "type" to "t"']);
    assert.equal(jsonOffsets('{"a":{"b":[0,{"c":7}]}}', ["a.b[1].c"]).get("a.b[1].c"), 18);
  });
});

test("a missing bibliography is reported where it is named, with the file there is", () => {
  writeFileSync(join(tmp, "references.bib"), "@book{a, author={A, B}, title={T}, year=2001}");
  const source = "---\ntitle: T\nbibliography: refs.bib\n---\n\nSee [@a].";
  const d = check({ source, from: "markdown", baseDir: tmp }).diagnostics.find((x) => x.code === "IO001")!;
  assert.equal(`${d.line}:${d.col}`, "3:15");
  assert.match(d.hint!, /references\.bib/);
  assert.deepEqual(check({ source: applyFixes(source, [d.fix!]).text, from: "markdown", baseDir: tmp }).diagnostics, []);
});

describe("values and files that cannot work", () => {
  test("margins that leave no page, and a margin that is no length", async () => {
    for (const margin of ["99cm", "huge"]) {
      const r = await convert({ source: "# Hi\n\nText.", from: "markdown", to: "pdf", margin });
      assert.deepEqual(r.diagnostics.map((d) => d.code), ["OPT001"]);
      assert.equal(r.stats?.pages, 1);
    }
    reported("---\ntitle: T\nmargin: 40cm\n---\n\nText.", "markdown", "OPT001", "3:1", /no room for text/);
  });
  test("a \\multicolumn over a billion columns, and \\fontsize", async () => {
    reported(latex("\\begin{tabular}{l}\\multicolumn{999999999}{c}{x}\\\\ \\end{tabular}"), "latex", "LTX005", "3:19", /the limit is 1000/);
    const r = await convert({ source: latex("\\fontsize{12}{14}\\selectfont Text."), from: "latex", to: "html" });
    assert.match(String(r.data), /<p><span style="font-size:1\.2em[^"]*">Text\.<\/span>/);
    reported(latex("\\fontsize{\\big}{14}\\selectfont Text."), "latex", "LTX007", "3:1", /not applied/);
  });
  test("check finds a damaged picture before the render does", () => {
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAX+XDSwAAAABJRU5ErkJggg==", "base64");
    writeFileSync(join(tmp, "whole.png"), png);
    writeFileSync(join(tmp, "cut.png"), png.subarray(0, 40));
    writeFileSync(join(tmp, "empty.png"), "");
    writeFileSync(join(tmp, "text.png"), "not a picture");
    const d = check({ source: "![w](whole.png)\n\n![c](cut.png)\n\n![e](empty.png)\n\n![t](text.png)", from: "markdown", baseDir: tmp }).diagnostics;
    assert.deepEqual(d.map((x) => [x.code, x.line]), [["IMG001", 3], ["IMG001", 5], ["IMG001", 7]]);
    assert.match(d.map((x) => x.message).join("\n"), /cut off[\s\S]*is empty[\s\S]*not a PNG/);
  });
});

describe("bold text that shows its stars", () => {
  test("never closed", () => {
    reported("It ran **without changes here.", "markdown", "MD001", "1:8", /Unclosed \*\*/);
  });
  test("a space on the inner side of the stars", () => {
    reported("One\n** Bold** word", "markdown", "MD001", "2:1", /space after the first/, "One\n**Bold** word");
    reported("**Note: **read this", "markdown", "MD001", "1:1", /space before the closing/, "**Note:** read this");
  });
  test("stars that mean something else", () => {
    for (const ok of ["2 ** 3 is 8", "pass **kwargs on, or f(**kw)", "0.45** and 0.3*", "*p < 0.05, **p < 0.01", "\\*\\*not bold", "**fine** and ***both***", "`**`"]) assert.deepEqual(diagnose(ok, "markdown"), [], ok);
  });
});

describe("labels", () => {
  const ref = (source: string) => diagnose(source, "markdown").find((d) => d.code === "REF001");
  test("a name of another kind is never a safe fix, however near", () => {
    const d = ref("# Period {#sec:period}\n\nSee @eq:period.");
    assert.equal(d?.fix?.safe, false);
    assert.equal(d?.hint, 'No equation here has that label. The nearest name, "sec:period", is a section');
    assert.equal(ref("# Setup {#sec:setup}\n\nSee @eq:setup and $\\ref{eq:setup}$.")?.fix?.safe, false);
    assert.equal(ref("# Period {#sec:period}\n\nSee [it](#eq:period).")?.fix?.safe, false);
    const inMath = diagnose("# Period {#sec:period}\n\n$x \\text{ by } \\ref{eq:period}$", "markdown").find((x) => x.code === "REF001");
    assert.equal(inMath?.fix?.safe, false);
  });
  test("a misspelt name of the same kind still is, also with a nearer name of another kind beside it", () => {
    const d = ref("# Period {#sec:period}\n\n$$T$$ {#eq:periods}\n\nSee @eq:period.");
    assert.deepEqual([d?.fix?.new, d?.fix?.safe], ["eq:periods", true]);
    reported("# Intro {#sec:intro}\n\nSee @sec:intr.", "markdown", "REF001", "3:5", /undefined label/, "# Intro {#sec:intro}\n\nSee @sec:intro.");
    // tab: and tbl: are the same kind.
    assert.equal(ref("| a |\n|---|\n| b |\n\nTable: T. {#tbl:sales}\n\nSee @tab:sales.")?.fix?.safe, true);
  });
  test("inside display math they number the equation, and references find it", () => {
    assert.deepEqual(diagnose("# Period {#sec:period}\n\n$$ T = 2\\pi\\sqrt{L/g} {#eq:period} $$\n\nSee @eq:period.", "markdown"), []);
  });
  test("elsewhere in a formula they are said to be labels", () => {
    for (const s of ["$x {#eq:a}$", "$$x {#eq:a} + y$$", "\\begin{equation}\nx {#eq:a}\n\\end{equation}"]) {
      const d = diagnose(s, "markdown").find((x) => x.code === "MATH001");
      assert.match(d?.hint ?? "", /looks like a label.*\\label\{eq:a\}/, s);
    }
    assert.match(diagnose("$x # y$", "markdown")[0]?.hint ?? "", /literal #/);
  });
});

describe("links inside the document", () => {
  const pdfLinks = async (source: string) => (await convert({ source, from: "markdown", to: "html" })).data!.toString();
  test("to nothing", () => {
    reported("# Method {#sec:method}\n\nSee [it](#sec:metod).", "markdown", "REF001", "3:5", /goes nowhere/, "# Method {#sec:method}\n\nSee [it](#sec:method).");
    assert.equal(diagnose("# A\n\nSee [it](#nowhere-near).", "markdown")[0]?.severity, "warning");
  });
  test("a label, a heading's own name, and names written another way all arrive", async () => {
    const source = "# My Method {#sec:method}\n\n# Set Up!\n\n[a](#sec:method) [b](#sec-method) [c](#Set-Up) [d](#set-up) [e](#top) [f]{#here} [g](#here) <a id=\"raw\"></a>[h](#raw)";
    assert.deepEqual(diagnose(source, "markdown"), []);
    const html = await pdfLinks(source);
    const ids = new Set([...html.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]));
    for (const m of html.matchAll(/href="#([^"]+)"/g)) if (m[1] !== "top") assert.ok(ids.has(m[1]!), `#${m[1]} is there`);
    const pdf = await convert({ source: source.replace(/\[e\].*/, ""), from: "markdown", to: "pdf" });
    assert.deepEqual(pdf.diagnostics.map((d) => d.message), []);
  });
  test("is said once in a PDF, at its line", async () => {
    const { diagnostics } = await convert({ source: "# A\n\n[x](#gone)", from: "markdown", to: "pdf" });
    assert.deepEqual(diagnostics.map((d) => `${d.code} ${d.line}`), ["REF001 3"]);
  });
});

describe("other things said now", () => {
  test("a table row with a cell forgotten, but not a group's name alone in its row", () => {
    reported("| a | b | c |\n|---|---|---|\n| 1 | 2 |", "markdown", "TBL001", "3:1", /2 cells but the table has 3/);
    assert.deepEqual(diagnose("| a | b | c |\n|---|---|---|\n| **Group** |\n| 1 | 2 | 3 |", "markdown"), []);
  });
  test("a picture asked for wider than the page", async () => {
    const input = join(tmp, "wide.md");
    writeFileSync(join(tmp, "bar.svg"), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 6"><rect width="20" height="6"/></svg>');
    const notes = async (width: string) => {
      writeFileSync(input, `![A bar](bar.svg){width=${width}}`);
      return (await convert({ input, to: "pdf" })).diagnostics.map((d) => `${d.code} ${d.message}`);
    };
    const wide = await notes("30cm");
    assert.equal(wide.length, 1, wide.join("; "));
    assert.match(wide[0]!, /^LAY007 Picture set [\d.]+ cm wide to fit the column \(30cm was asked for\)/);
    assert.deepEqual(await notes("5cm"), []);
    assert.deepEqual(await notes("100%"), []);
  });
});

describe("pandoc's bracketed spans", () => {
  test("become what they say, with their text", async () => {
    const html = (await convert({ source: 'A [line]{.underline}, [Caps]{.smallcaps}, [red *text*]{color="#c00"}, [blue]{style="color: #0000ff"}, [plain]{.whatever}, [site](https://a.example){target="_blank"} and [k](https://b.example){:target="_blank"}.', from: "markdown", to: "html" })).data!.toString();
    for (const want of ["<u>line</u>", ">Caps</span>", 'style="color:#cc0000">red <em>text</em></span>', 'style="color:#0000ff">blue</span>', "<span>plain</span>", '<a href="https://a.example">site</a> and <a href="https://b.example">k</a>.']) assert.ok(html.includes(want), `${want} in ${/<p>A .*<\/p>/.exec(html)?.[0]}`);
  });
  test("leave braces alone that are no attributes", async () => {
    const html = (await convert({ source: "x[3]{y} and [not]{a span} and [a] {b}", from: "markdown", to: "html" })).data!.toString();
    assert.ok(html.includes("x[3]{y} and [not]{a span} and [a] {b}"));
  });
});
