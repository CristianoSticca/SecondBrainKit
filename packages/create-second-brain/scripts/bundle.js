// Packs the kit (every file tracked by git, minus the site, CI and this package) into kit.json,
// one entry per file with its mode, so dotfiles, .obsidian and the executable bit survive npm.
import { execFileSync } from "node:child_process";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const pkgDir = resolve(here, "..");
const root = resolve(pkgDir, "../..");
const pkg = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8"));

const skip = [/^\.github\//, /^site\//, /^packages\//];
const listed = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" })
  .split("\0")
  .filter((f) => f && !skip.some((re) => re.test(f)));

const files = {};
let bytes = 0;
for (const rel of listed) {
  const abs = join(root, rel);
  let st;
  try { st = statSync(abs); } catch { continue; } // deleted in the working tree
  if (!st.isFile()) continue;
  const data = readFileSync(abs);
  bytes += data.length;
  files[rel] = { mode: st.mode & 0o111 ? 0o755 : 0o644, data: data.toString("base64") };
}
for (const must of ["tools/cli.py", "tools/kit.py", "brain", "vault/index.md"]) {
  if (!files[must]) throw new Error(`bundle is missing ${must}`);
}
const commit = execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
writeFileSync(join(pkgDir, "kit.json"), JSON.stringify({ version: pkg.version, commit, files }));
console.log(`kit.json: ${Object.keys(files).length} files, ${(bytes / 1024).toFixed(0)} KB, from ${commit}`);
