#!/usr/bin/env node
/**
 * Speed and memory of two builds, compared fairly on a busy machine: every measurement runs old
 * and new in turn, round by round (swapping who goes first). Reported are the median
 * time on the clock and the mean processor time, which other work on the machine disturbs less.
 *
 *   node scripts/speed-compare.mjs <old dist> <new dist> [--rounds 9] [--only cold,api,mcp] [--match text] [--json out.json]
 *
 * The same build given twice shows how far apart two equal builds land just now. --match picks api runs.
 *
 * cold: whole command-line runs, from spawn to exit, with the peak memory of each.
 * api:  the same calls again and again in one process per build.
 * mcp:  tool calls to one server per build, and the memory each server holds afterwards.
 *
 * It does not judge: it prints numbers. Every child has a time limit and is stopped at the end.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import { fork, spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const show = join(root, "examples/showcase/showcase.md");
const article = join(root, "examples/latex/article.tex");
const memo = join(root, "bench/corpus/a/17-okr-memo.md");

/** 2,000 short paragraphs under 200 headings, with a formula and a reference each. */
function paragraphs(run) {
  const parts = ["---\nnumber-sections: true\n---\n"];
  for (let k = 0; k < 200; k++) {
    parts.push(`# Section ${k} {#sec:s${k}}\n`);
    for (let j = 0; j < 10; j++) parts.push(`Paragraph ${j} with $x_${j}^2 + y$ and a reference to @sec:s${Math.max(0, k - 1)}.\n`);
  }
  return `${parts.join("\n")}\nrun ${run}\n`;
}

/** About 1 MB of Markdown: prose, lists, tables and code, every paragraph different. */
function megabyte(run) {
  const words = "the of a measure layout engine reads each paragraph and sets it in lines whose badness stays small while pages fill from top to bottom figures float notes gather at the foot".split(" ");
  let s = 7;
  const next = () => (s = (s * 1103515245 + 12345) & 0x7fffffff);
  const prose = (n) => Array.from({ length: n }, () => words[next() % words.length]).join(" ");
  const parts = [`# Run ${run}\n`];
  let size = 0;
  for (let k = 0; size < 1_000_000; k++) {
    const p = `## Part ${k}\n\n${prose(80)}.\n\nSee *${prose(4)}* and **${prose(3)}** in \`code ${k}\`: ${prose(60)}.\n\n- ${prose(12)}\n- ${prose(9)}\n\n| a | b |\n|---|---|\n| ${prose(2)} | ${k} |\n`;
    parts.push(p);
    size += p.length;
  }
  return parts.join("\n");
}

// ---------------------------------------------------------------- the child that holds one build's API
if (process.argv[2] === "--child") {
  const api = await import(pathToFileURL(join(process.argv[3], "texwright.mjs")).href);
  const jobs = {
    "warm check showcase": () => api.check({ input: show }),
    "warm pdf showcase": () => api.convert({ input: show, to: "pdf" }),
    "warm pdf article": () => api.convert({ input: article, to: "pdf" }),
    "warm pdf memo": () => api.convert({ input: memo, to: "pdf" }),
    "warm html showcase": () => api.convert({ input: show, to: "html" }),
    "2,000 paragraphs check": (i) => api.check({ source: paragraphs(i) }),
    "2,000 paragraphs pdf": (i) => api.convert({ source: paragraphs(i), to: "pdf" }),
    "1 MB markdown check": (i) => api.check({ source: megabyte(i) }),
    "1 MB markdown pdf": (i) => api.convert({ source: megabyte(i), to: "pdf" }),
  };
  process.on("message", async ({ label, run }) => {
    const c0 = process.cpuUsage();
    const t0 = performance.now();
    const res = await jobs[label](run);
    const ms = performance.now() - t0;
    const c = process.cpuUsage(c0);
    process.send({ ms, cpu: (c.user + c.system) / 1000, diagnostics: res.diagnostics.length, peak: process.resourceUsage().maxRSS / 1024 });
  });
  process.on("disconnect", () => process.exit(0));
  process.send({ ready: true });
} else await compare();

async function compare() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { rounds: { type: "string", default: "9" }, only: { type: "string", default: "cold,api,mcp" }, json: { type: "string" }, match: { type: "string", default: "" } } });
  if (positionals.length !== 2) {
    process.stderr.write("usage: node scripts/speed-compare.mjs <old dist> <new dist> [--rounds 9] [--only cold,api,mcp] [--json out.json]\n");
    process.exit(2);
  }
  const dists = positionals.map((d) => resolve(d));
  const rounds = Math.max(1, Number(values.rounds) || 9);
  const parts = new Set(values.only.split(","));
  const tmp = mkdtempSync(join(tmpdir(), "tw-compare-"));
  const table = {};
  const median = (xs) => {
    const a = [...xs].sort((x, y) => x - y);
    return a.length % 2 ? a[a.length >> 1] : (a[a.length / 2 - 1] + a[a.length / 2]) / 2;
  };
  const round1 = (x) => Math.round(x * 10) / 10;
  const change = (old, now) => (old ? `${now >= old ? "+" : ""}${((now / old - 1) * 100).toFixed(0)}%` : "").padStart(5);
  const record = (label, old, now, unit = "MB") => {
    table[label] = { old: round1(old), new: round1(now), unit };
    process.stdout.write(`${label.padEnd(28)} ${String(round1(old)).padStart(8)} ${String(round1(now)).padStart(8)} ${unit} ${change(old, now)}\n`);
  };
  /** Two lists of { ms, cpu }: clock and processor time. */
  const recordTimes = (label, [a, b]) => {
    const [ms0, ms1] = [a, b].map((rs) => median(rs.map((r) => r.ms)));
    // The mean, not the median: Windows counts processor time in ticks of 15.6 ms.
    const [cpu0, cpu1] = [a, b].map((rs) => rs.reduce((t, r) => t + r.cpu, 0) / rs.length);
    table[label] = { old: round1(ms0), new: round1(ms1), oldCpu: round1(cpu0), newCpu: round1(cpu1), unit: "ms" };
    process.stdout.write(`${label.padEnd(28)} ${String(round1(ms0)).padStart(8)} ${String(round1(ms1)).padStart(8)} ms ${change(ms0, ms1)}   cpu ${String(round1(cpu0)).padStart(8)} ${String(round1(cpu1)).padStart(8)} ms ${change(cpu0, cpu1)}\n`);
  };
  process.stdout.write(`${"".padEnd(28)} ${"old".padStart(8)} ${"new".padStart(8)}\n`);
  /** Both builds in turn, `n` rounds after `skip` unrecorded ones; returns one list of results per build. */
  const alternate = async (n, skip, f) => {
    const out = [[], []];
    for (let r = -skip; r < n; r++) for (const k of r % 2 ? [1, 0] : [0, 1]) {
      const v = await f(k, r + skip);
      if (r >= 0) out[k].push(v);
    }
    return out;
  };

  if (parts.has("cold")) {
    // Preloaded into each run: writes its processor time and peak memory on exit.
    const probe = join(tmp, "probe.cjs");
    const used = join(tmp, "used.json");
    writeFileSync(probe, `process.on("exit", () => { const c = process.cpuUsage(); require("node:fs").writeFileSync(process.env.TW_USED, JSON.stringify({ cpu: (c.user + c.system) / 1000, peak: process.resourceUsage().maxRSS / 1024 })); });\n`);
    const runs = {
      "cold --version": ["--version"],
      "cold check memo": ["check", memo],
      "cold check showcase": ["check", show],
      "cold pdf memo": [memo, "-o", join(tmp, "a.pdf")],
      "cold pdf showcase": [show, "-o", join(tmp, "b.pdf")],
      "cold html showcase": [show, "-o", join(tmp, "b.html")],
    };
    for (const [label, args] of Object.entries(runs)) {
      const res = await alternate(rounds, 1, async (k) => {
        const t0 = performance.now();
        const r = spawnSync(process.execPath, ["-r", probe, join(dists[k], "cli.mjs"), ...args], { cwd: tmp, timeout: 60_000, env: { ...process.env, TW_USED: used } });
        const ms = performance.now() - t0;
        if (r.status !== 0) throw new Error(`${label}: exit ${r.status} ${String(r.stderr).slice(0, 300)}`);
        return { ms, ...JSON.parse(readFileSync(used, "utf8")) };
      });
      recordTimes(label, res);
      if (label === "cold check memo" || label === "cold pdf showcase") record("  peak memory", median(res[0].map((r) => r.peak)), median(res[1].map((r) => r.peak)));
    }
  }

  if (parts.has("api")) {
    const kids = dists.map((d) => fork(fileURLToPath(import.meta.url), ["--child", d], { execArgv: [] }));
    const ask = (kid, msg) =>
      new Promise((ok, no) => {
        const t = setTimeout(() => no(new Error(`no answer in 60 s: ${JSON.stringify(msg)}`)), 60_000);
        kid.once("message", (m) => (clearTimeout(t), ok(m)));
        if (msg) kid.send(msg);
      });
    try {
      await Promise.all(kids.map((kid) => ask(kid)));
      const job = async (label, n, skip) => {
        if (!label.includes(values.match)) return undefined;
        const res = await alternate(n, skip, (k, run) => ask(kids[k], { label, run }));
        if (res[0].at(-1).diagnostics !== res[1].at(-1).diagnostics) process.stdout.write(`  (${label}: ${res[0].at(-1).diagnostics} diagnostics before, ${res[1].at(-1).diagnostics} now)\n`);
        recordTimes(label, res);
        return res;
      };
      for (const label of ["warm check showcase", "warm pdf showcase", "warm pdf article", "warm pdf memo", "warm html showcase"]) await job(label, rounds, 4);
      for (const label of ["2,000 paragraphs check", "2,000 paragraphs pdf", "1 MB markdown check"]) await job(label, 5, 1);
      const last = await job("1 MB markdown pdf", 3, 1);
      if (last) record("api process, peak", last[0].at(-1).peak, last[1].at(-1).peak);
    } finally {
      for (const kid of kids) kid.kill();
    }
  }

  if (parts.has("mcp")) {
    const servers = dists.map((d) => {
      const p = spawn(process.execPath, [join(d, "cli.mjs"), "mcp"], { cwd: root, stdio: ["pipe", "pipe", "ignore"] });
      const waiting = new Map();
      let buf = "";
      let id = 0;
      p.stdout.setEncoding("utf8").on("data", (s) => {
        buf += s;
        for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
          const m = JSON.parse(buf.slice(0, i));
          buf = buf.slice(i + 1);
          waiting.get(m.id)?.(m);
        }
      });
      const call = (method, params) =>
        new Promise((ok, no) => {
          const t = setTimeout(() => no(new Error(`MCP ${method}: no answer in 20 s`)), 20_000);
          waiting.set(++id, (m) => (clearTimeout(t), waiting.delete(m.id), ok(m)));
          p.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
        });
      return { p, call, tool: (name, args) => call("tools/call", { name, arguments: args }) };
    });
    try {
      for (const s of servers) await s.call("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "compare", version: "1" } });
      const timed = async (label, f, n = 25) => {
        for (let run = 0; run < 4; run++) for (const s of servers) await f(s, run);
        // The processor time of a server is read before and after, and shared out over its calls.
        const before = servers.map((s) => usage(s.p.pid).cpu);
        const res = await alternate(n, 0, async (k, run) => {
          const t0 = performance.now();
          await f(servers[k], 10 + run);
          return { ms: performance.now() - t0 };
        });
        servers.forEach((s, k) => {
          const cpu = (usage(s.p.pid).cpu - before[k]) / n;
          for (const r of res[k]) r.cpu = cpu;
        });
        recordTimes(label, res);
      };
      await timed("mcp check memo", (s) => s.tool("check_document", { path: "bench/corpus/a/17-okr-memo.md" }));
      await timed("mcp render short text", (s, i) => s.tool("render_document", { source: `# Memo ${i}\n\nHello *there*, run ${i}.\n\n- a\n- b\n` }));
      await timed("mcp preview showcase", (s) => s.tool("preview_page", { path: "examples/showcase/showcase.md" }), 7);
      const held = servers.map((s) => usage(s.p.pid).memory);
      if (held.every(Boolean)) record("mcp server memory", held[0], held[1]);
    } finally {
      for (const s of servers) s.p.kill();
    }
  }

  if (values.json) writeFileSync(values.json, `${JSON.stringify(table, null, 1)}\n`);
  rmSync(tmp, { recursive: true, force: true });
  process.exit(0);
}

/** Processor time in ms and resident memory in MB of a running process. */
function usage(pid) {
  if (process.platform === "win32") {
    const r = spawnSync("powershell", ["-NoProfile", "-Command", `$p = Get-Process -Id ${pid}; "$($p.TotalProcessorTime.TotalMilliseconds) $($p.WorkingSet64)"`]);
    const [cpu, bytes] = String(r.stdout).trim().split(" ").map(Number);
    return { cpu, memory: bytes / 2 ** 20 };
  }
  const [time, kb] = String(spawnSync("ps", ["-o", "time=,rss=", "-p", String(pid)]).stdout).trim().split(/\s+/);
  return { cpu: time.split(/[:-]/).reduce((t, x) => t * 60 + Number(x), 0) * 1000, memory: Number(kb) / 1024 };
}
