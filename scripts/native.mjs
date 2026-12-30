#!/usr/bin/env node
/**
 * Builds native/texwright.wasm from native/src. Only needed after changing
 * the Rust: the built file is kept in the repository, so nobody needs Rust to
 * build or install texwright. Needs cargo and the wasm32-unknown-unknown target.
 *
 *   npm run native [-- --check]     --check: fail when the kept file is not what the source gives
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const dir = join(dirname(fileURLToPath(import.meta.url)), "..", "native");
const target = process.env.CARGO_TARGET_DIR ?? join(dir, "target");
const r = spawnSync("cargo", ["build", "--release", "--lib", "--target", "wasm32-unknown-unknown", "--offline"], {
  cwd: dir,
  stdio: "inherit",
  env: { ...process.env, CARGO_TARGET_DIR: target, RUSTFLAGS: `--remap-path-prefix=${homedir()}=/home --remap-path-prefix=${dir}=/native` },
});
if (r.status !== 0) process.exit(r.status ?? 1);
const built = readFileSync(join(target, "wasm32-unknown-unknown", "release", "texwright_native.wasm"));
// sx!: the file is published, so nothing about the machine that built it may be inside.
if (built.includes(homedir()) || built.toString("latin1").includes(homedir().replaceAll("\\", "/"))) {
  console.error("native: the built file names this machine's home folder");
  process.exit(1);
}
const kept = join(dir, "texwright.wasm");
if (process.argv.includes("--check")) {
  const same = readFileSync(kept).equals(built);
  console.log(same ? "native: up to date" : "native: texwright.wasm differs from what the source gives; run npm run native");
  process.exit(same ? 0 : 1);
}
writeFileSync(kept, built);
console.log(`native: texwright.wasm (${Math.round(built.length / 1024)} KB)`);
