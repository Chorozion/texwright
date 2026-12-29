/**
 * Office equations: each construct's structure, that nothing of a formula gets lost, and that the
 * XML obeys the schema.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Diagnostics } from "../src/diagnostics.js";
import { mathml } from "../src/math/index.js";
import { type OmmlOptions, omml, ommlDisplay } from "../src/math/omml.js";
import { checkElements, parseXmlStrict, textOfXml } from "./docx-validator.js";

function write(tex: string, display = false, more: Partial<OmmlOptions> = {}) {
  const diagnostics = new Diagnostics();
  const xml = omml(tex, { display, macros: {}, diagnostics, ...more });
  return { xml, codes: diagnostics.sorted().map((d) => d.code) };
}

/** The structure without its run markup: x^2 is "sSup(e(x)sup(2))". */
function shape(tex: string, display = false): string {
  const { xml } = write(tex, display);
  assert.ok(xml, tex);
  return xml
    .replace(/<m:(\w+Pr)>.*?<\/m:\1>/g, (s) => s.replace(/<m:ctrlPr>.*?<\/m:ctrlPr>/g, "").replace(/<m:\w+Pr>|<\/m:\w+Pr>/g, "").replace(/<m:(\w+) m:val="([^"]*)"\/>/g, "[$1=$2]").replace(/<m:(\w+)\/>/g, "[$1]"))
    .replace(/<m:r>|<\/m:r>|<m:t(?: [^>]*)?>|<\/m:t>/g, "")
    .replace(/<m:(\w+)\/>/g, "$1()")
    .replace(/<m:(\w+)>/g, "$1(")
    .replace(/<\/m:\w+>/g, ")")
    .replace(/^oMath\((.*)\)$/, "$1");
}

describe("Office equations", () => {
  it("writes the plain constructs", () => {
    assert.equal(shape("x^2"), "sSup(e(x)sup(2))");
    assert.equal(shape("x_i^2"), "sSubSup(e(x)sub(i)sup(2))");
    assert.equal(shape("\\frac{a}{b}"), "f(num(a)den(b))");
    assert.equal(shape("\\binom{n}{k}"), "d([begChr=(][endChr=)]e(f([type=noBar]num(n)den(k))))");
    assert.equal(shape("\\sqrt{x}"), "rad([degHide=1]deg()e(x))");
    assert.equal(shape("\\sqrt[3]{x}"), "rad(deg(3)e(x))");
    assert.equal(shape("\\hat{x}"), "acc([chr=\u0302]e(x))");
    assert.equal(shape("\\overline{ab}"), "bar([pos=top]e(ab))");
    assert.equal(shape("{}^{14}_{6}\\mathrm{C}"), "sPre(sub(6)sup(14)e([sty=p]C))");
  });

  it("puts what an operator applies to inside it", () => {
    assert.equal(shape("\\sum_{i=1}^n a_i + 1", true), "oMathPara(oMath(nary([chr=∑][limLoc=undOvr]sub(i=1)sup(n)e(sSub(e(a)sub(i))))+1))");
    assert.equal(shape("\\sum_{i}x"), "nary([chr=∑][limLoc=subSup][supHide=1]sub(i)sup()e(x))");
    assert.equal(shape("\\int_0^1 f\\,dx = 2"), "nary([chr=∫][limLoc=subSup]sub(0)sup(1)e(f\u2006dx))=2");
    assert.equal(shape("\\sin x"), "func(fName([sty=p]sin)e(x))");
    assert.equal(shape("\\sin(x)dx."), "func(fName([sty=p]sin)e((x)))dx.");
    assert.equal(shape("\\oiint_S F"), "nary([chr=∯][limLoc=subSup][supHide=1]sub(S)sup()e(F))");
    assert.equal(shape("\\lim_{x\\to0} f", true), "oMathPara(oMath(func(fName(limLow(e([sty=p]lim)lim(x→0)))e(f))))");
  });

  it("writes delimiters with their separators", () => {
    assert.equal(shape("\\left(a\\middle|b\\right]"), "d([begChr=(][sepChr=|][endChr=]]e(a)e(b))");
    assert.equal(shape("\\left.x\\right|"), "d([begChr=][endChr=|]e(x))");
  });

  it("writes matrices, cases and aligned lines", () => {
    assert.match(shape("\\begin{pmatrix}a&b\\\\c&d\\end{pmatrix}"), /^d\(\[begChr=\(\]\[endChr=\)\]e\(m\(.*\[count=2\]\[mcJc=center\].*mr\(e\(a\)e\(b\)\)mr\(e\(c\)e\(d\)\)\)\)\)$/);
    assert.match(shape("\\begin{cases}1&x\\\\0&y\\end{cases}"), /^d\(\[begChr=\{\]\[endChr=\]e\(m\(/);
    assert.equal(shape("\\begin{aligned}a&=b\\\\&=c\\end{aligned}"), "eqArr(e(a&amp;=b)e(&amp;=c))");
  });

  it("keeps fonts, colours and words", () => {
    assert.equal(shape("\\mathbb{R}\\mathcal{F}\\mathbf{v}\\boldsymbol{\\alpha}"), "[scr=double-struck][sty=p]R[scr=script][sty=p]F[sty=b]v[sty=bi]α");
    const { xml } = write("\\color{red}x\\text{ if }", false, { run: (r) => (r.color ? `<w:rPr><w:color w:val="${r.color}"/></w:rPr>` : "") });
    assert.match(xml!, /<m:r><w:rPr><w:color w:val="FF0000"\/><\/w:rPr><m:t>x<\/m:t><\/m:r>/);
    assert.match(xml!, /<m:nor\/>.*<m:t xml:space="preserve"> if <\/m:t>/);
  });

  it("numbers rows, and hands them out one by one", () => {
    const o: OmmlOptions = { display: true, macros: {}, diagnostics: new Diagnostics(), tags: ["1", null, "2"] };
    const d = ommlDisplay("\\begin{align}a&=b\\\\c&=d\\\\e&=f\\end{align}", o)!;
    assert.deepEqual(d.lines!.map((l) => l.tag), ["(1)", undefined, "(2)"]);
    assert.deepEqual(d.aligns, ["right", "left"]);
    assert.equal(d.lines![0]!.cells.length, 2);
    assert.equal(ommlDisplay("x=1", { ...o, tags: "7" })!.tag, "(7)");
    assert.match(omml("x=1", { ...o, tags: "7" })!, /\(7\)/);
    assert.match(omml("\\begin{align}a&=b\\\\c&=d\\end{align}", o)!, /\(1\)/);
    assert.equal(ommlDisplay("x\\tag{*}", o)!.tag, "(*)");
  });

  it("reports what does not parse, and what it can only approximate", () => {
    const bad = write("\\frac{a}{");
    assert.equal(bad.xml, undefined);
    assert.deepEqual(bad.codes, ["MATH001"]);
    assert.deepEqual(write("\\begin{array}{c|c}a&b\\end{array}").codes, ["OFF002"]);
  });

  it("is bounded on deep nesting", () => {
    const deep = `${"\\sqrt{".repeat(3000)}x${"}".repeat(3000)}`;
    const { xml, codes } = write(deep);
    assert.ok(xml !== undefined || codes.includes("MATH001"));
    const wide = write("\\sum ".repeat(3000) + "x");
    assert.ok(wide.xml);
  });

  const ZOO = [
    "x'^2+y''", "a \\le b \\not= c \\neq d", "\\overbrace{a+b}^{n}\\underbrace{c}_{m}", "\\xrightarrow[a]{b}", "\\overset{!}{=}\\underset{x}{\\max}\\stackrel{a}{=}", "\\dddot{x}\\ddddot{y}",
    "\\begin{vmatrix}1&2\\\\3&4\\end{vmatrix}", "\\begin{array}{lr}a&b\\\\\\hline c&d\\end{array}", "\\substack{a\\\\b}", "\\prod_{\\substack{i<j\\\\j<n}} x_{ij}", "\\iiint_V \\nabla\\cdot F\\,dV=\\oint_S F",
    "\\operatorname*{argmax}_{\\theta} L(\\theta)", "\\ce{H2O + CO2 -> H2CO3}", "\\cancel{x}\\bcancel{y}\\xcancel{z}", "\\boxed{E=mc^2}", "\\phantom{x}\\hphantom{y}\\vphantom{z}", "a\\bmod b \\pmod{n}",
    "\\mathfrak{g}\\mathsf{A}\\mathtt{b}\\mathrm{d}\\mathit{e}", "\\left\\{\\frac{a}{b}\\middle|c\\right\\}", "\\big(\\Big[\\bigg\\{x\\bigg\\}\\Big]\\big)", "\\vec{v}\\widehat{abc}\\widetilde{xyz}\\overrightarrow{AB}\\underleftarrow{CD}",
    "\\text{for all $x$ in \\textbf{bold}}", "\\textcolor{blue}{a}+\\color{red}b", "a\\quad b\\qquad c\\;d\\!e", "\\cfrac{1}{2+\\cfrac{1}{3}}", "\\genfrac{[}{]}{0pt}{}{a}{b}", "\\begin{gathered}a\\\\b\\end{gathered}",
    "\\begin{split}a&=b\\\\&=c\\end{split}", "\\sideset{_1^2}{_3^4}\\prod", "\\log_2 8 = 3", "\\lim\\limits_{n\\to\\infty}a_n", "\\sum\\nolimits_i x", "|x|\\,\\|y\\|", "\\Gamma\\varGamma\\alpha\\partial\\ell\\hbar", "\\ldots\\cdots\\vdots\\ddots", "^2", "_a", "\\frac{}{}", "\\sqrt{}",
  ];

  it("obeys the schema for every construct, and keeps every letter", () => {
    for (const tex of ZOO) {
      for (const display of [false, true]) {
        const diagnostics = new Diagnostics();
        const xml = omml(tex, { display, macros: {}, diagnostics });
        if (diagnostics.sorted().some((d) => d.code === "MATH001")) {
          assert.equal(xml, undefined, tex);
          continue;
        }
        assert.ok(xml, tex);
        const ns = 'xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math" xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
        const root = parseXmlStrict(`<w:p ${ns}>${xml}</w:p>`);
        assert.deepEqual(checkElements(root), [], tex);
        // Every letter and digit of the MathML is in the equation too.
        const letters = (s: string) => [...s.normalize("NFKD").replace(/[^\p{L}\p{N}]/gu, "")].sort().join("");
        const html = mathml(tex, { display, macros: {}, diagnostics: new Diagnostics() }).replace(/<annotation[^>]*>.*?<\/annotation>/gs, "").replace(/<mphantom>.*?<\/mphantom>/gs, "").replace(/<[^>]+>/g, "").replace(/&(lt|gt|amp);/g, "").replace(/&#x([0-9a-f]+);/gi, (_, h: string) => String.fromCodePoint(parseInt(h, 16)));
        const have = letters(textOfXml(root));
        for (const c of new Set(letters(html))) assert.ok(have.includes(c), `${tex}: ${c} is missing from ${have}`);
      }
    }
  });
});
