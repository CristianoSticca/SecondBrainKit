import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const bin = join(dirname(fileURLToPath(import.meta.url)), "..", "bin", "create-second-brain.js");
const run = (args, opts = {}) => spawnSync(process.execPath, [bin, ...args], {
  encoding: "utf8", input: opts.input ?? "", cwd: opts.cwd, env: { ...process.env, NO_COLOR: "1", HOME: opts.home ?? process.env.HOME },
});
const tmp = () => mkdtempSync(join(tmpdir(), "csb-"));

test("help and version", () => {
  assert.match(run(["--help"]).stdout, /npx create-second-brain \[folder\]/);
  assert.match(run(["--version"]).stdout, /^\d+\.\d+\.\d+ \(kit [0-9a-f]+\)/);
  assert.equal(run(["--nope"]).status, 2);
});

test("copies the whole kit, dotfiles and executable bit included", () => {
  const dir = join(tmp(), "kit");
  const r = run([dir, "--no-setup"]);
  assert.equal(r.status, 0, r.stderr);
  for (const f of ["tools/cli.py", "vault/.gitignore", "vault/.obsidian/app.json", ".gitignore", "SETUP.md"]) {
    assert.ok(existsSync(join(dir, f)), f);
  }
  assert.ok(!existsSync(join(dir, "site")), "site is not part of the kit");
  if (process.platform !== "win32") assert.ok(statSync(join(dir, "brain")).mode & 0o100);
});

test("runs the setup, then updates in place without touching the configuration", () => {
  const base = tmp(), dir = join(base, "kit"), vault = join(base, "vault");
  const answers = ["Nova", "", "", vault, "1", "", "n", "n", "n", "n", "y"].join("\n") + "\n";
  let r = run([dir], { input: answers, home: base });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok(existsSync(join(vault, "_kit", "INSTRUCTIONS.md")));
  const config = readFileSync(join(dir, "kit.config.json"), "utf8");
  r = run([dir], { home: base });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /Kit updated/);
  assert.equal(readFileSync(join(dir, "kit.config.json"), "utf8"), config);
});

test("refuses a folder that has other files", () => {
  const dir = tmp();
  mkdirSync(join(dir, "x"));
  writeFileSync(join(dir, "x", "notes.md"), "mine");
  const r = run([join(dir, "x")]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /not empty/);
  assert.equal(readFileSync(join(dir, "x", "notes.md"), "utf8"), "mine");
});
