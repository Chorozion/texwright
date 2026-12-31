/**
 * Charts from data (src/charts): what a ```chart block may say, what is reported when it is wrong,
 * and what every drawing must hold: labels that do not touch, bars that stand on zero, colors that
 * can be told apart, and a bounded cost for any input.
 * How a chart looks is judged by eye, not here.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { type Block, type Inline, walkBlocks } from "../src/ast.js";
import { DEFAULT_BRAND } from "../src/brand.js";
import { chartOf, type ChartSpec } from "../src/chart.js";
import { chartColors, colorDistance, grayDistance, seriesColors } from "../src/charts/colors.js";
import { formatCode, writeNumber } from "../src/charts/format.js";
import { drawChart, renderChart } from "../src/charts/index.js";
import { axisFor, spread } from "../src/charts/kit.js";
import { kindOf, parseChart, readNumber } from "../src/charts/parse.js";
import { Diagnostics } from "../src/diagnostics.js";
import { textWidth } from "../src/diagram/text.js";
import { convert } from "../src/index.js";
import { memoryContext } from "../src/parse/context.js";
import { parseMarkdown } from "../src/parse/markdown.js";
import { renderDocumentDiagrams } from "../src/transform/diagrams.js";

const spec = (body: string, attrs?: Record<string, string>): ChartSpec => {
  const p = parseChart(body, attrs);
  assert.deepEqual(p.errors, [], body);
  assert.ok(p.spec, body);
  return p.spec;
};
const F = "```";

/** Well formed, and free of numbers no renderer can place. */
function sound(svg: string): void {
  assert.ok(svg.startsWith("<svg") && svg.endsWith("</svg>"));
  assert.ok(!/NaN|Infinity|undefined/.test(svg.replace(/aria-label="[^"]*"/, "").replace(/<text[^>]*>[^<]*/g, "")), "no NaN, Infinity or undefined");
  const stack: string[] = [];
  for (const m of svg.matchAll(/<(\/?)([a-zA-Z]+)[^>]*?(\/?)>/g)) {
    if (m[3]) continue;
    if (m[1]) assert.equal(stack.pop(), m[2]);
    else stack.push(m[2]);
  }
  assert.equal(stack.length, 0);
}

interface Box {
  s: string;
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

/** Level text with its measured box (turned labels are left out). */
function boxes(svg: string): Box[] {
  const out: Box[] = [];
  const level = svg.replace(/<g transform="rotate[^]*?<\/g>/g, "");
  let size = 12;
  for (const m of level.matchAll(/<g font-family="[^"]*" font-size="([\d.]+)"|<text x="([-\d.]+)" y="([-\d.]+)"([^>]*)>(.*?)<\/text>/g)) {
    if (m[1]) {
      size = Number(m[1]);
      continue;
    }
    const fs = Number(/font-size="([\d.]+)"/.exec(m[4])?.[1] ?? size);
    const s = m[5].replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
    const w = textWidth(s, fs, /font-weight="bold"/.test(m[5]));
    const x = Number(m[2]);
    const anchor = /text-anchor="(\w+)"/.exec(m[4])?.[1];
    const x0 = anchor === "end" ? x - w : anchor === "middle" ? x - w / 2 : x;
    out.push({ s, x0, x1: x0 + w, y0: Number(m[3]) - fs * 0.7, y1: Number(m[3]) });
  }
  return out;
}

/** No two labels touch and none leaves the picture. */
function legible(svg: string, what: string): void {
  sound(svg);
  const [, w, h] = /width="(\d+)" height="(\d+)"/.exec(svg)!.map(Number);
  const b = boxes(svg);
  assert.ok(b.length > 0, what);
  for (const t of b) assert.ok(t.x0 >= -1 && t.x1 <= w + 1 && t.y0 >= -1 && t.y1 <= h + 1, `${what}: "${t.s}" leaves the picture`);
  for (let i = 0; i < b.length; i++)
    for (let j = i + 1; j < b.length; j++) {
      const [p, q] = [b[i], b[j]];
      assert.ok(!(p.x0 < q.x1 - 0.5 && q.x0 < p.x1 - 0.5 && p.y0 < q.y1 - 0.5 && q.y0 < p.y1 - 0.5), `${what}: "${p.s}" and "${q.s}" overlap`);
    }
}

describe("chart block: data in every shape models write", () => {
  const want = { categories: ["Q1", "Q2"], series: [{ name: "2025", values: [3, 4] }, { name: "2024", values: [1, 2] }] };
  const shapes: Record<string, string> = {
    "series as a mapping, in the order written": "type: column\nx: [Q1, Q2]\nseries:\n  2025: [3, 4]\n  2024: [1, 2]",
    "synonyms and no brackets": "kind: columns\ncategories: Q1, Q2\ndata:\n  2025: 3, 4\n  2024: 1, 2",
    "a list with names": "type: column\nlabels:\n  - Q1\n  - Q2\nseries:\n  - name: 2025\n    values: [3, 4]\n  - name: '2024'\n    data:\n      - 1\n      - 2",
    "Chart.js as JSON": '{"type": "column", "data": {"labels": ["Q1", "Q2"], "datasets": [{"label": "2025", "data": [3, 4]}, {"label": "2024", "data": [1, 2]}]}}',
    "records": "type: column\ndata:\n  - {quarter: Q1, 2025: 3, 2024: 1}\n  - {quarter: Q2, 2025: 4, 2024: 2}",
    "a mapping of mappings": "type: column\ndata:\n  2025: {Q1: 3, Q2: 4}\n  2024: {Q1: 1, Q2: 2}",
    "CSV": "Quarter,2025,2024\nQ1,3,1\nQ2,4,2",
    "options and then CSV": "type: column\n\nQuarter;2025;2024\nQ1;3;1\nQ2;4;2",
    "CSV under data": "type: column\ndata: |\n  Quarter,2025,2024\n  Q1,3,1\n  Q2,4,2",
    "a Markdown table": "type: column\n| | 2025 | 2024 |\n|---|--:|--:|\n| Q1 | 3 | 1 |\n| Q2 | 4 | 2 |",
  };
  for (const [name, body] of Object.entries(shapes))
    it(name, () => {
      const s = spec(body);
      assert.equal(s.kind, "column");
      assert.deepEqual(s.categories, want.categories);
      assert.deepEqual(s.series, want.series);
    });

  it("reads one series, with and without categories", () => {
    assert.deepEqual(spec("x: [A, B]\ndata: [1, 2]").series, [{ name: "", values: [1, 2] }]);
    assert.deepEqual(spec("type: line\nvalues: [5, 6, 7]").categories, ["1", "2", "3"]);
    const pie = spec("type: pie\ndata:\n  Other: 1\n  2024: 2\n  10: 3");
    assert.deepEqual(pie.categories, ["Other", "2024", "10"], "keys that look like numbers keep their place");
  });

  it("reads scatter points", () => {
    const xy = { name: "", values: [5, 6, 9], x: [1, 2, 3] };
    for (const body of ["type: scatter\nx: [1, 2, 3]\ny: [5, 6, 9]", "type: scatter\npoints: [[1, 5], [2, 6], [3, 9]]", "type: xy\ndata:\n  - {x: 1, y: 5}\n  - {x: 2, y: 6}\n  - {x: 3, y: 9}"]) {
      const s = spec(body);
      assert.equal(s.kind, "scatter");
      assert.deepEqual(s.series[0].values, xy.values);
      assert.deepEqual(s.series[0].x, xy.x);
    }
    const two = spec("type: scatter\nseries:\n  A: [[1, 2], [3, 4]]\n  B: [[5, 6]]");
    assert.deepEqual(two.series.map((s) => [s.name, s.x, s.values]), [["A", [1, 3], [2, 4]], ["B", [5], [6]]]);
    const named = spec("type: scatter\nModel,Price,Rating\nA,120,3.9\nB,180,4.4");
    assert.deepEqual([named.categories, named.series[0].x, named.series[0].values, named.xLabel], [["A", "B"], [120, 180], [3.9, 4.4], "Price"]);
  });

  it("reads kinds, stacking and lines over columns", () => {
    assert.deepEqual(kindOf("100% stacked bar chart"), { kind: "bar", stacked: "percent", combo: false });
    assert.deepEqual(kindOf("Donut"), { kind: "doughnut", combo: false });
    assert.equal(spec("type: bar\nstacked: percent\nx: [A]\nseries: {P: [1], Q: [2]}").stacked, "percent");
    const combo = [
      "type: combo\nx: [A, B]\nseries: {Sales: [1, 2], Target: [2, 3]}",
      "type: column\nx: [A, B]\nline: Target\nseries: {Sales: [1, 2], Target: [2, 3]}",
      "type: bar\nx: [A, B]\nseries:\n  - {name: Sales, data: [1, 2]}\n  - {name: Target, type: line, data: [2, 3]}",
      "type: column\nx: [A, B]\nseries:\n  Sales: [1, 2]\nline:\n  Target: [2, 3]",
    ];
    for (const c of combo) {
      const s = spec(c);
      assert.equal(s.kind, "column", c);
      assert.deepEqual(s.series.map((x) => x.as), [undefined, "line"], c);
    }
  });

  it("reads words, ranges and formats", () => {
    const s = spec('type: line\ntitle: Issue #4: growth # not a comment inside\nx-label: Year\ny axis title: "Share"\nyrange: 0..100\nformat: #,##0\nlabels: true\nlegend: bottom\ndata: [10, 20]');
    assert.equal(s.title, "Issue #4: growth");
    assert.deepEqual([s.xLabel, s.yLabel, s.yMin, s.yMax, s.format, s.labels, s.legend], ["Year", "Share", 0, 100, "#,##0", true, "bottom"]);
    assert.equal(spec("| M | V |\n|---|---|\n| a | $1,200 |\n| b | $900 |").format, "$#,##0");
    assert.equal(spec("x,y\na,45%\nb,55.5%").format, '0.0"%"');
    assert.deepEqual(spec("data: [1, null, n/a, 4]").series[0].values, [1, null, null, 4]);
    assert.equal(spec("data: [1, 2]", { type: "line", stacked: "false" }).kind, "line");
  });
});

describe("chart block: mistakes", () => {
  const report = (body: string) => parseChart(body);

  it("says where the lengths differ and draws the rest", () => {
    const p = report("type: column\nx: [Q1, Q2, Q3]\nseries:\n  North: [1, 2, 3]\n  South: [4, 5]");
    assert.equal(p.errors.length, 1);
    const e = p.errors[0];
    assert.deepEqual([e.line, e.col, e.severe], [4, 2, true]);
    assert.match(e.message, /"South" has 2 values but there are 3 categories/);
    assert.match(e.hint!, /"Q3"/);
    assert.deepEqual(p.spec!.series[1].values, [4, 5, null]);
  });

  it("points at text among the numbers, with a fix when the number is plain", () => {
    const p = report('x: [A, B, C]\ndata: [12, "1,200", lots]');
    assert.deepEqual(p.errors.map((e) => [e.line, e.col, e.severe]), [[1, 11, false], [1, 20, true]]);
    assert.deepEqual(p.errors[0].fix, { old: '"1,200"', new: "1200" });
    assert.equal(p.errors[1].fix, undefined);
    assert.deepEqual(p.spec!.series[0].values, [12, 1200, null]);
  });

  it("finds the nearest kind and option", () => {
    const p = report("type: colunm\ntitel: Sales\ndata: [1, 2]");
    assert.deepEqual(p.errors.map((e) => e.fix), [{ old: "colunm", new: "column" }, { old: "titel", new: "title" }].reverse().sort((a) => (a.old === "titel" ? -1 : 1)));
    assert.equal(p.spec!.kind, "column");
    assert.equal(p.spec!.title, "Sales");
    assert.match(report("type: sankey\ndata: [1, 2]").errors[0].message, /not a chart type/);
  });

  it("closes a forgotten bracket", () => {
    const p = report("x: [A, B\ndata: [1, 2]");
    assert.deepEqual(p.errors[0].fix, { old: "[A, B", new: "[A, B]" });
    assert.deepEqual([p.spec!.categories, p.spec!.series[0].values], [["A", "B"], [1, 2]]);
  });

  it("keeps bars on zero, and percentages under 101 of them", () => {
    const p = report("type: column\nymin: 50\nformat: 0%\nx: [A, B]\ndata: [60, 70]");
    assert.equal(p.spec!.yMin, undefined);
    assert.equal(p.spec!.format, '0"%"');
    assert.equal(p.errors.length, 2);
    assert.ok(p.errors.every((e) => !e.severe));
    assert.equal(spec("type: line\nymin: 50\ndata: [60, 70]").yMin, 50);
  });

  it("refuses negative slices and data without numbers", () => {
    const p = report("type: pie\ndata: {A: 3, B: -1}");
    assert.match(p.errors[0].message, /negative/);
    assert.deepEqual(p.spec!.series[0].values, [3, null]);
    for (const body of ["", "type: line", "just some words", "title: x\ndata: []", "x: [a]\ndata: [b]"]) {
      const q = report(body);
      assert.equal(q.spec, undefined, body);
      assert.ok(q.errors.some((e) => e.severe), body);
    }
  });
});

describe("chart numbers", () => {
  it("reads numbers written for people", () => {
    assert.deepEqual(readNumber("-1.5e3"), { value: -1500 });
    assert.equal(readNumber("(1,250)").value, -1250);
    assert.equal(readNumber("−7").value, -7);
    assert.equal(readNumber("1.2M").value, 1_200_000);
    assert.equal(readNumber("€ 5").prefix, "€");
    for (const s of ["1,5", "12 apples", "Q1", "1.2.3", "--4"]) assert.equal(readNumber(s).bad, "text", s);
    for (const s of ["1e999", "Infinity", "-.inf"]) assert.equal(readNumber(s).bad, "infinite", s);
    assert.deepEqual(readNumber("NaN"), { value: null });
  });
  it("writes Excel codes, and knows other spellings", () => {
    const w = (v: number, c: string) => writeNumber(v, formatCode(c));
    assert.equal(w(1234.5, "#,##0"), "1,235");
    assert.equal(w(0.456, "0.0%"), "45.6%");
    assert.equal(w(-1200, "$#,##0"), "−$1,200");
    assert.equal(w(2_500_000, '0.0,,"M"'), "2.5M");
    assert.equal(w(-3, "0;(0)"), "(3)");
    assert.equal(w(7, "0 kg"), "7 kg");
    assert.equal(w(0.5, "percent"), "50%");
    assert.equal(w(1234.567, "$,.2f"), "$1,234.57");
    assert.equal(w(1.5, "0.0##"), "1.5");
    assert.equal(formatCode("nonsense"), undefined);
  });
  it("steps an axis evenly at any size", () => {
    assert.deepEqual(axisFor(0, 9.7, { steps: 5 }).ticks, [0, 2, 4, 6, 8, 10]);
    assert.deepEqual(axisFor(0, 3, { steps: 5, whole: 1 }).ticks, [0, 1, 2, 3]);
    for (const [a, b] of [[0, 0], [5, 5], [-3, 8], [1.0000001, 1.0000002], [0, 1e-9], [-9.99, 9.99]]) {
      const x = axisFor(a, b, { steps: 5 });
      assert.ok(x.lo <= a + 1e-9 && x.hi >= b - 1e-9 && x.hi > x.lo && x.ticks.length >= 2 && x.ticks.length < 14, `${a}..${b}`);
    }
  });
  it("spreads names apart inside their bounds", () => {
    const y = spread([50, 51, 52, 10, 99], [10, 10, 10, 10, 10], 0, 100);
    const s = [...y].sort((a, b) => a - b);
    s.forEach((v, i) => assert.ok(v >= 5 - 1e-6 && v <= 95 + 1e-6 && (!i || v - s[i - 1] >= 10 - 1e-6)));
    assert.ok(y[0] < y[1] && y[1] < y[2]);
  });
});

describe("chart colors", () => {
  it("keeps the first color and each series' color as series are added", () => {
    const p = DEFAULT_BRAND.colors.chart;
    assert.equal(seriesColors(p, 1)[0], p[0]);
    assert.deepEqual(seriesColors(p, 4), seriesColors(p, 9).slice(0, 4));
  });
  it("sets neighbors apart for color-blind readers and on gray paper", () => {
    for (const palette of [DEFAULT_BRAND.colors.chart, ["#c00000", "#00a000"], ["#336699"], ["#111111", "#eeeeee", "#ff0000"]]) {
      const c = seriesColors(palette, 8);
      for (let i = 1; i < 8; i++) {
        assert.ok(colorDistance(c[i - 1], c[i]) >= 8, `${palette[0]}: ${c[i - 1]} ${c[i]} ${colorDistance(c[i - 1], c[i])}`);
        assert.ok(grayDistance(c[i - 1], c[i]) >= 6, `${palette[0]}: ${c[i - 1]} ${c[i]} gray ${grayDistance(c[i - 1], c[i])}`);
      }
      assert.equal(new Set(c).size, 8);
    }
  });
  it("uses a palette given, an author's color, and never what is no color", () => {
    const s: ChartSpec = { kind: "column", categories: ["a"], series: [{ name: "x", values: [1] }, { name: "y", values: [2], color: "#ff0000" }, { name: "z", values: [2], color: 'red" onload="x' }] };
    const c = chartColors(s, ["#102030"]);
    assert.equal(c[0], "#102030");
    assert.equal(c[1], "#ff0000");
    assert.match(c[2], /^#[0-9a-f]{6}$/);
    assert.ok(drawChart(s, { palette: ["#102030"] }).svg.includes("#102030"));
  });
});

describe("chart drawings", () => {
  const rnd = (() => {
    let s = 7;
    return () => (s = (s * 16807) % 2147483647) / 2147483647;
  })();
  const words = ["North", "Customer acquisition", "R&D", "International partner and reseller channels", "Q1", "<b>bold</b>", "Überlingen", "Incomprehensibilities"];

  it("keeps labels apart for every kind, size and shape of data", () => {
    let count = 0;
    for (const kind of ["column", "bar", "line", "area", "pie", "doughnut", "scatter"] as const)
      for (const cats of [1, 2, 5, 12, 31, 60])
        for (const n of [1, 2, 5, 8])
          for (const mode of [0, 1, 2, 3]) {
            if ((kind === "pie" || kind === "doughnut") && n > 1) continue;
            const scale = [1, 1e6, 1e-6, 0][mode];
            const s: ChartSpec = {
              kind,
              title: mode % 2 ? "A title that is long enough to need a second line when the chart it stands on is a narrow one" : "Sales",
              categories: Array.from({ length: cats }, (_, i) => (mode === 1 ? `20${10 + (i % 80)}` : `${words[(i + n) % words.length]} ${i}`)),
              series: Array.from({ length: n }, (_, k) => ({ name: words[k], values: Array.from({ length: cats }, () => (rnd() < 0.05 ? null : (rnd() - (mode === 2 && kind !== "pie" && kind !== "doughnut" ? 0.5 : 0)) * scale)), ...(kind === "scatter" ? { x: Array.from({ length: cats }, () => rnd() * 50) } : {}) })),
              labels: mode !== 1,
              ...(n > 1 && mode === 2 ? { stacked: true } : {}),
              ...(mode === 1 ? { yLabel: "Thousands of something", xLabel: "Year", legend: n % 2 ? ("right" as const) : ("bottom" as const) } : {}),
            };
            if (kind === "scatter") for (const q of s.series) q.values = q.values.map((v) => v ?? 0);
            for (const width of [600, 300]) legible(drawChart(s, { width }).svg, `${kind} ${cats}x${n} mode ${mode} width ${width}`);
            count++;
          }
    assert.ok(count > 400);
  });

  it("stands bars on zero and draws what the numbers say", () => {
    const svg = drawChart({ kind: "column", categories: ["A", "B"], series: [{ name: "", values: [50, 100] }] }).svg;
    const bars = [...svg.matchAll(/<path d="M[\d.]+ ([\d.]+)V([\d.]+)Q[\d.]+ ([\d.]+)[^"]*" fill="#/g)].map((m) => Number(m[1]) - Number(m[3]));
    assert.equal(bars.length, 2);
    assert.ok(Math.abs(bars[1] / bars[0] - 2) < 0.01, String(bars));
  });

  it("names series beside their lines, or in a legend when asked", () => {
    const s: ChartSpec = { kind: "line", categories: ["a", "b", "c"], series: [{ name: "Alpha", values: [1, 2, 3] }, { name: "Beta", values: [3, 2, 1] }] };
    const direct = boxes(drawChart(s).svg).find((b) => b.s === "Alpha")!;
    assert.ok(direct.x0 > 450);
    const bottom = drawChart({ ...s, legend: "bottom" });
    assert.ok(boxes(bottom.svg).find((b) => b.s === "Alpha")!.y1 > bottom.height - 30);
    assert.ok(!drawChart({ ...s, legend: "none" }).svg.includes(">Alpha<"));
  });

  it("says in words what it shows", () => {
    const alt = renderChart("type: column\ntitle: Revenue\ny-label: EUR\nx: [Q1, Q2, Q3]\nseries:\n  2024: [120, 135, 110]\n  2025: [140, 160, 155]").alt;
    assert.equal(alt, "Column chart: Revenue. 2 series (2024, 2025) over 3 categories, Q1 to Q3. 2024 (EUR): lowest 110 (Q3), highest 135 (Q2). 2025 (EUR): lowest 140 (Q1), highest 160 (Q2).");
    assert.match(renderChart("type: pie\ndata: {A: 3, B: 1}").alt, /^Pie chart\. 2 parts: A 75%, B 25%\.$/);
  });

  it("a ring beside long names keeps its size, and the names stay whole and inside", () => {
    const c = spec("type: doughnut\nlabels: [Tools and safety gear, Insurance and training, Signs and maps, Volunteer events]\nvalues: [8000, 5000, 4000, 3000]");
    const { svg, width } = drawChart(c, { width: 380, height: 330 });
    const r = Math.max(...[...svg.matchAll(/A([\d.]+) /g)].map((m) => Number(m[1])));
    assert.ok(r >= 75, `the ring is ${r} wide`);
    for (const w of ["Tools", "gear", "Insurance", "training", "Volunteer", "events"]) assert.ok(svg.includes(w), w);
    assert.ok(!svg.includes("\u2026"));
    assert.ok(width <= 380.01);
  });

  it("lays the chart out for the width it is shown at", () => {
    const at = (width: string) => Number(/width="(\d+)"/.exec(renderChart("data: [1, 2]", { attrs: { width } }).svg)![1]);
    assert.equal(at("50%"), 300);
    assert.equal(at("4in"), 384);
    assert.equal(at("9999px"), 1200);
  });
});

describe("chart limits", () => {
  const quick = (body: string, ms = 3000): ReturnType<typeof renderChart> => {
    const t = performance.now();
    const r = renderChart(body);
    assert.ok(performance.now() - t < ms, `${Math.round(performance.now() - t)} ms`);
    if (r.svg) {
      sound(r.svg);
      assert.ok(r.svg.length < 4_000_000, `svg of ${r.svg.length}`);
    }
    return r;
  };
  it("draws values at the ends of what a number holds", () => {
    for (const data of ["[1e308, -1e308, 5e307]", "[1e-320, 2e-320]", "[1e308, 1e308]", "[5e-324, 1e308]", "[1e300, 1]", "[0, -0]"])
      for (const type of ["column", "bar", "line", "area", "pie", "doughnut", "scatter", "stacked column"]) quick(`type: ${type}\nseries:\n  A: ${data}\n  B: ${data}\nlabels: true`);
  });
  it("cuts too many points, series and letters, and says so", () => {
    const many = Array.from({ length: 200_000 }, (_, i) => i % 97).join(", ");
    for (const type of ["column", "bar", "line", "area", "pie", "scatter"]) {
      const r = quick(`type: ${type}\ndata: [${many}]`, 8000);
      assert.ok(r.errors.some((e) => /only the first|more than/.test(e.message)), type);
      assert.ok(r.spec!.series[0].values.length <= 10_000);
    }
    const wide = quick(`type: line\nseries:\n${Array.from({ length: 3000 }, (_, i) => `  s${i}: [1, 2, 3]`).join("\n")}`);
    assert.equal(wide.spec!.series.length, 40);
    const long = "x".repeat(500_000);
    const text = quick(`title: ${long}\ny-label: ${long}\nx: [${long}, ${"word ".repeat(50_000)}]\nseries:\n  ${long}: [1, 2]\n  B: [2, 3]`);
    assert.ok(text.spec!.title!.length <= 240);
  });
  it("survives nonsense", () => {
    for (const body of ["[".repeat(5000), "{".repeat(5000), "- ".repeat(3000), "a:\n".repeat(2000), ":::::", "|||||\n|||||", ",,,,\n,,,,", "type: [a]\ndata: {b: {c: {d: [1]}}}", "\u0000\u0001: \ud800", "data: [[[1]]]", "x: {}\ny: {}", "- - - 1", "series: 5", "__proto__: [1]\nconstructor: [2]", '"', "data: [1, 2", "data:\n\t- 1\n\t- 2"]) quick(body);
  });
});

describe("charts in documents", () => {
  const images = (md: string, palette?: readonly string[]) => {
    const diagnostics = new Diagnostics();
    const ctx = { ...memoryContext(), diagnostics, file: "a.md" };
    diagnostics.registerSource("a.md", md);
    const doc = parseMarkdown(md, ctx);
    renderDocumentDiagrams(doc, diagnostics, "a.md", () => palette);
    const found: { image: Extract<Inline, { t: "Image" }>; figure: Extract<Block, { t: "Figure" }> }[] = [];
    walkBlocks(doc.blocks, (b) => {
      if (b.t === "Figure" && b.content[0]?.t === "Plain" && b.content[0].content[0]?.t === "Image") found.push({ image: b.content[0].content[0], figure: b });
    });
    return { found, items: diagnostics.items };
  };

  it("makes a numbered figure that can be referred to", async () => {
    const md = `See @fig:rev.\n\n${F}{.chart #fig:rev caption="Revenue in *euros*" width="80%"}\ntype: column\nx: [A, B]\ndata: [1, 2]\n${F}\n`;
    const { found, items } = images(md);
    assert.deepEqual(items, []);
    assert.equal(found[0].figure.label, "fig:rev");
    assert.equal(found[0].image.width, "80%");
    assert.deepEqual(chartOf(found[0].image), { kind: "column", categories: ["A", "B"], series: [{ name: "", values: [1, 2] }] });
    const res = await convert({ source: md, from: "markdown", to: "html" });
    assert.match(String(res.data), /Figure[^\d<]{1,8}1/);
    assert.match(String(res.data), /aria-label="Column chart\./);
  });

  it("reports a mistake at its place, inside a list too", () => {
    const { items } = images(`Text.\n\n- item\n\n  ${F}chart\n  x: [A, B]\n  data: [1, oops]\n  ${F}\n`);
    assert.equal(items.length, 1);
    assert.deepEqual([items[0].code, items[0].line, items[0].col, items[0].excerpt?.slice(items[0].col! - 1)], ["CHART001", 7, 13, "oops]"]);
  });

  it("takes the brand's colors", () => {
    const svg = Buffer.from(images(`${F}chart\ndata: [1, 2]\n${F}\n`, ["#123456"]).found[0].image.src.split(",")[1], "base64").toString("utf8");
    assert.ok(svg.includes("#123456"));
  });

  it("takes them from the brand file a document names, for every output", async () => {
    const md = `---\ntitle: T\n---\n\n${F}chart\ndata: [1, 2]\n${F}\n`;
    const dir = mkdtempSync(join(tmpdir(), "tw-chart-"));
    try {
      writeFileSync(join(dir, "brand.yaml"), 'name: Test\ncolors:\n  chart: ["#0a5c36", "#e0a100"]\n');
      const html = async (source: string) => convert({ source, baseDir: dir, from: "markdown", to: "html" });
      const branded = await html(md.replace("title: T", "title: T\nbrand: brand.yaml"));
      assert.deepEqual(branded.diagnostics, []);
      assert.ok(String(branded.data).includes("#0a5c36"));
      assert.ok(String((await html(md)).data).includes(DEFAULT_BRAND.colors.chart[0]));
      const wrong = await html(md.replace("title: T", "title: T\nbrand: missing.yaml"));
      assert.equal(wrong.diagnostics.filter((d) => d.code.startsWith("BRAND")).length, 1, "a bad brand is reported once");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("knows a misspelt fence from another language", () => {
    const fence = (lang: string, body: string) => images(`${F}${lang}\n${body}\n${F}\n`).items.map((d) => [d.code, d.fix?.new, d.fix?.safe]);
    assert.deepEqual(fence("chrat", "type: line\ndata: [1, 2]"), [["DIAG002", "chart", true]]);
    assert.deepEqual(fence("bar-chart", "x: [a]\ndata: [1]"), [["DIAG002", "chart", true]]);
    assert.deepEqual(fence("dart", "var x = 1;"), []);
  });

  it("gives Mermaid pies and xy charts their numbers and leaves their picture alone", () => {
    const pie = images(`${F}mermaid\npie showData title Pets\n  "Dogs" : 5\n  "Cats" : 3\n${F}\n`).found[0].image;
    assert.deepEqual(chartOf(pie), { kind: "pie", title: "Pets", categories: ["Dogs", "Cats"], series: [{ name: "Pets", values: [5, 3] }], labels: true });
    const xy = images(`${F}mermaid\nxychart-beta\n  title "T"\n  x-axis [a, b, c]\n  y-axis "EUR" 0 --> 10\n  bar "B" [1, 2, 3]\n  line [4, 5]\n${F}\n`).found[0].image;
    assert.deepEqual(chartOf(xy), { kind: "column", title: "T", categories: ["a", "b", "c"], series: [{ name: "B", values: [1, 2, 3] }, { name: "Line 2", values: [4, 5, null], as: "line" }], yLabel: "EUR", yMin: 0, yMax: 10 });
    assert.equal(chartOf(images(`${F}mermaid\nflowchart LR\n a --> b\n${F}\n`).found[0].image), undefined);
  });
});
