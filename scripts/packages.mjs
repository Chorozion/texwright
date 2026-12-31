#!/usr/bin/env node
/**
 * Builds the packages that put texwright into agents, from one skill (packages/skill) and the
 * built engine. Nothing is published or installed: everything lands in .mybuild/release/packages.
 *
 *   texwright-<version>.mcpb          Claude desktop extension (local MCP server, asks for a folder)
 *   claude-marketplace/texwright/     Claude Code plugin: the skill and the MCP server
 *   claude-marketplace/directory/texwright/ the skill without the engine, for Anthropic's directory
 *   openai-marketplace/plugins/texwright/   ChatGPT and Codex plugin: the same
 *   texwright-skill.zip               the skill alone
 *
 *   node scripts/packages.mjs [--out <dir>]
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const { values } = parseArgs({ options: { out: { type: "string", default: join(root, ".mybuild", "release", "packages") } } });
const out = resolve(values.out);
if (!relative(root, out) || !/packages$/.test(out)) throw new Error("--out must be a folder named packages: it is emptied first");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const { ZipWriter } = await import(pathToFileURL(join(root, "dist/src/ooxml/zip.js")).href);
const { createMcpServer } = await import(pathToFileURL(join(root, "dist/src/mcp.js")).href);

/** What the engine needs at run time: the bundle and its data, not the module files or type declarations. */
const RUNTIME = ["dist/cli.mjs", "dist/worker.mjs", "dist/texwright-core.js", "dist/texwright.mjs", "themes", "brands", "fonts", "hyphenation", "native/texwright.wasm", "templates", "AGENTS.md", "CHEATSHEET.md", "LICENSE", "THIRD-PARTY-NOTICES.md"];
const about = {
  description: "Reports, résumés, invoices, menus, slides and charts as PDF, Word and PowerPoint files, from text, with checks an agent can act on",
  author: { name: "Thomas Garren (SOPHIA XT LLC)", url: "https://sophiaxt.com" },
  homepage: pkg.homepage ?? "https://github.com/Chorozion/texwright",
  license: pkg.license,
  keywords: ["documents", "pdf", "docx", "pptx", "latex", "markdown", "slides"],
};

const write = (file, value) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, typeof value === "string" ? value : `${JSON.stringify(value, null, 2)}\n`);
};

/** The engine under `dir`, with a package.json that says what version it is. */
function engine(dir) {
  for (const f of RUNTIME) {
    if (!existsSync(join(root, f))) throw new Error(`${f} is missing; run npm run build first`);
    cpSync(join(root, f), join(dir, f), { recursive: true });
  }
  write(join(dir, "package.json"), { name: pkg.name, version: pkg.version, type: "module", license: pkg.license });
}

function files(dir) {
  return readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1)).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)]));
}

const TRY = 'Try: "Write a two-page report on our third quarter from these numbers, as a Word file."\n';

/** What someone sees who opens the package: its icon, how to install it (`install`, if there is a command) and how to start (`guide`). */
function front(dir, icon, how, install = "", guide = TRY) {
  cpSync(join(root, "packages/icon.png"), join(dir, icon));
  cpSync(join(root, "LICENSE"), join(dir, "LICENSE"));
  write(join(dir, "README.md"), `# texwright\n\n${about.description}. ${how}\n\n${install}It runs on your computer, needs Node.js 20 or newer and nothing else, and sends nothing anywhere.\n\n${guide}\nSource and guides: ${about.homepage}\n`);
}

/** `dir` as a ZIP, paths from `base`. */
function zip(dir, target, base = dir) {
  const z = new ZipWriter();
  for (const f of files(dir)) z.add(relative(base, f).replace(/\\/g, "/"), readFileSync(f));
  writeFileSync(target, z.finish());
}

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

// ---------------------------------------------------------------- the skill
const skill = join(out, "skill", "texwright");
cpSync(join(root, "packages/skill"), skill, { recursive: true });
write(join(skill, "references/cheatsheet.md"), readFileSync(join(root, "CHEATSHEET.md"), "utf8"));
zip(skill, join(out, "texwright-skill.zip"), join(out, "skill"));

// ---------------------------------------------------------------- Claude desktop extension
const listed = await createMcpServer({ root }).handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/list" });
const extension = join(out, "claude-extension");
engine(extension);
front(extension, "icon.png", "This extension asks for one folder and works only inside it.");
write(join(extension, "manifest.json"), {
  manifest_version: "0.3",
  name: "texwright",
  display_name: "texwright",
  version: pkg.version,
  description: about.description,
  long_description: "Write a report, paper, letter, résumé, invoice, menu, certificate or slide deck as text and get a finished PDF, Word, PowerPoint or web page. Equations, citations, charts, diagrams and your company's branding are built in. It works in the one folder you choose, on this computer, and sends nothing anywhere.",
  author: about.author,
  repository: { type: "git", url: "https://github.com/Chorozion/texwright" },
  homepage: about.homepage,
  license: about.license,
  icon: "icon.png",
  keywords: about.keywords,
  server: {
    type: "node",
    entry_point: "dist/cli.mjs",
    mcp_config: { command: "node", args: ["${__dirname}/dist/cli.mjs", "mcp", "--root", "${user_config.folder}"], env: {} },
  },
  tools: listed.result.tools.map((t) => ({ name: t.name, description: t.description.split(/(?<=\.)\s/)[0].slice(0, 300) })),
  compatibility: { platforms: ["darwin", "win32", "linux"], runtimes: { node: ">=20.0.0" } },
  user_config: {
    folder: { type: "directory", title: "Documents folder", description: "texwright reads and writes only inside this folder", required: true, default: "${DOCUMENTS}" },
  },
});
zip(extension, join(out, `texwright-${pkg.version}.mcpb`));

// ---------------------------------------------------------------- Claude Code plugin
// This folder, as it is, is the public repository github.com/Chorozion/texwright-plugin.
const claude = join(out, "claude-marketplace");
const install = "Install it in Claude Code:\n\n~~~\n/plugin marketplace add Chorozion/texwright-plugin\n/plugin install texwright@texwright\n~~~\n\nOn Claude Code 2.1.275 or later, one line does both:\n\n~~~\n/plugin install texwright --marketplace Chorozion/texwright-plugin\n~~~\n\n";
// sx: the directory's policy asks for three example requests, what the plugin runs, help and a contact.
const claudeGuide = `## Things to ask for

- "Write a two-page report on our third quarter from sales.csv, with a chart, as a Word file."
- "Make a seven-slide pitch deck for a bakery that wants a $60,000 loan, in PowerPoint."
- "Turn notes.md into a PDF with numbered equations and a bibliography."
- "Check paper.tex, fix what you can, and show me the pages."

## What it runs and what it touches

- Claude Code starts one Node.js program, \`engine/dist/cli.mjs mcp\`, in your project folder. It talks to Claude over standard input and output, opens no network port and ends with the session. Each document is made in a worker thread with a time limit.
- It reads and writes only inside the project folder. It also reads the fonts installed on your computer. A document given as text with no file name to save to goes into your system's temporary folder.
- It makes no network requests: no telemetry, no downloads, and pictures with a web address are left out.
- It collects and keeps nothing about you, and needs no account or key.
- When the MCP tools are not available, the skill tells Claude to use a \`texwright\` command, if you have installed one.

\`engine/dist\` is texwright ${pkg.version} exactly as it is on npm, bundled from the readable TypeScript in the source repository.

## If something goes wrong

- **The tools don't appear.** Run \`node --version\`; it must be 20 or newer. Then run \`/mcp\` in Claude Code to see the server's state.
- **PATH001.** The file is outside the project folder. Move it in, or start Claude Code in the folder that holds it.
- **Anything else.** Each message has a code, a line number and a hint. Ask Claude to explain the code, or open an issue with the message and the document.

Questions and bugs: https://github.com/Chorozion/texwright/issues
Security problems: https://github.com/Chorozion/texwright/security/policy
`;
engine(join(claude, "texwright", "engine"));
cpSync(skill, join(claude, "texwright/skills/texwright"), { recursive: true });
front(join(claude, "texwright"), ".claude-plugin/icon.png", "This plugin adds the texwright skill and its MCP server, which works inside your project folder.", install, claudeGuide);
// sx: no --root here. Claude Code starts the server in the project folder, which is the default root,
// and the directory refuses variables other than CLAUDE_PLUGIN_ROOT in a server's command.
write(join(claude, "texwright/.claude-plugin/plugin.json"), {
  name: "texwright",
  version: pkg.version,
  ...about,
  repository: "https://github.com/Chorozion/texwright",
  mcpServers: { texwright: { command: "node", args: ["${CLAUDE_PLUGIN_ROOT}/engine/dist/cli.mjs", "mcp"] } },
});
write(join(claude, ".claude-plugin/marketplace.json"), {
  name: "texwright",
  description: "texwright for Claude Code",
  owner: { name: about.author.name },
  plugins: [{ name: "texwright", source: "./texwright", description: about.description }],
});

// sx: Anthropic's directory takes programs and local servers from Verified organizations only, so this
// folder holds the skill alone. Once SOPHIA XT is Verified, the engine can go in here under the same listing.
const light = join(claude, "directory/texwright");
cpSync(skill, join(light, "skills/texwright"), { recursive: true });
const lightSkill = join(light, "skills/texwright/SKILL.md");
const swap = (text, from, to) => {
  if (text.split(from).length !== 2) throw new Error(`packages/skill/SKILL.md no longer has, once: ${from}`);
  return text.replace(from, () => to);
};
let words = readFileSync(lightSkill, "utf8").replace(/\r\n/g, "\n");
words = swap(words, "Turns Markdown or notes into Word or PDF in one step, with nothing else installed.", "Turns Markdown or notes into Word or PDF in one step. Needs texwright on the computer.");
words = swap(words, "Otherwise use the command `texwright`. Both do the same work.", "Otherwise use the command `texwright`. Both do the same work.\n\nThis skill does not contain texwright itself. If the tools are missing and `texwright --version` fails, don't install anything yourself. Tell the person that texwright is a free program they can add from https://www.npmjs.com/package/texwright, then offer to make the file another way, and do that if they prefer it.");
write(lightSkill, words);
cpSync(join(root, "packages/icon.png"), join(light, ".claude-plugin/icon.png"));
cpSync(join(root, "LICENSE"), join(light, "LICENSE"));
write(join(light, "README.md"), `# texwright

${about.description}. This plugin teaches Claude to write documents with texwright, a free, open-source program that runs on your computer.

## What you need

The plugin holds instructions only. It contains no program and starts nothing. For Claude to make files with it, texwright has to be on your computer, with Node.js 20 or newer. Its npm page says how to add it: https://www.npmjs.com/package/texwright

Without texwright, Claude tells you it is missing and offers to make the file another way.

## Things to ask for

- "Write a two-page report on our third quarter from sales.csv, with a chart, as a Word file."
- "Make a seven-slide pitch deck for a bakery that wants a $60,000 loan, in PowerPoint."
- "Turn notes.md into a PDF with numbered equations and a bibliography."
- "Check paper.tex, fix what you can, and show me the pages."

## What happens to your documents

They stay on your computer, as far as texwright is concerned: it makes no network requests, collects nothing and needs no account. Claude reads the documents you ask it to work on, as it does with any file.

## If something goes wrong

- **Claude says texwright is missing.** Add it from the npm page above, then start a new session.
- **A message with a code, such as PATH001.** Ask Claude to explain it; each one has a line number and a hint.
- **Anything else.** Open an issue with the message and the document.

Questions and bugs: https://github.com/Chorozion/texwright/issues
Security problems: https://github.com/Chorozion/texwright/security/policy
Source and guides: ${about.homepage}
`);
write(join(light, ".claude-plugin/plugin.json"), { name: "texwright", version: pkg.version, ...about, repository: "https://github.com/Chorozion/texwright" });

cpSync(join(claude, "texwright/README.md"), join(claude, "README.md"));
cpSync(join(root, "LICENSE"), join(claude, "LICENSE"));
// The engine is checked byte for byte against the npm release, so git must not change line endings.
write(join(claude, ".gitattributes"), "* -text\n");

// ---------------------------------------------------------------- ChatGPT and Codex plugin
const openai = join(out, "openai-marketplace");
const plugin = join(openai, "plugins/texwright");
engine(join(plugin, "engine"));
cpSync(skill, join(plugin, "skills/texwright"), { recursive: true });
write(join(plugin, "skills/texwright/agents/openai.yaml"), 'interface:\n  display_name: "texwright"\n  short_description: "Documents, slides and Office files from text"\n');
front(plugin, "icon.png", "This plugin adds the texwright skill and its MCP server, which keeps documents in Documents/texwright.");
// sx: neither layout can say which folder the user is working in, so documents go to one of their own.
const server = { command: "node", args: ["./engine/dist/cli.mjs", "mcp", "--root", "~/Documents/texwright"], cwd: "./" };
const shown = { displayName: "texwright", shortDescription: "Documents, slides and Office files from text", longDescription: about.description, developerName: "SOPHIA XT LLC", category: "Productivity", capabilities: ["Read", "Write"], websiteURL: about.homepage };
const base = { name: "texwright", version: pkg.version, description: about.description, author: about.author, homepage: about.homepage, repository: "https://github.com/Chorozion/texwright", license: about.license, keywords: about.keywords };
write(join(plugin, "plugin.json"), { $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", ...base, extensions: { "com.openai": { interface: shown } } });
write(join(plugin, "mcp.json"), { $schema: "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json", mcpServers: { texwright: { type: "stdio", ...server } } });
// The older layout, for Codex versions that don't read the root manifest yet.
write(join(plugin, ".codex-plugin/plugin.json"), { ...base, skills: "./skills/", mcpServers: "./.mcp.json", interface: shown });
write(join(plugin, ".mcp.json"), { mcpServers: { texwright: server } });
write(join(openai, ".agents/plugins/marketplace.json"), {
  name: "texwright",
  interface: { displayName: "texwright" },
  plugins: [{ name: "texwright", source: { source: "local", path: "./plugins/texwright" }, policy: { installation: "AVAILABLE", authentication: "ON_INSTALL" }, category: "Productivity" }],
});

for (const name of readdirSync(out)) {
  const p = join(out, name);
  const size = statSync(p).isDirectory() ? files(p).reduce((n, f) => n + statSync(f).size, 0) : statSync(p).size;
  console.log(`${name.padEnd(28)} ${(size / 2 ** 20).toFixed(1)} MB`);
}
