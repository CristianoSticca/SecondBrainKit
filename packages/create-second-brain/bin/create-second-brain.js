#!/usr/bin/env node
// npx create-second-brain [folder]
// Copies Second Brain Kit into a folder on this computer and starts the guided setup.
// Run it again on the same folder to update the kit: your configuration, vault and own modules stay.
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_FOLDER = "second-brain-kit";
const MIN_PYTHON = [3, 9];
const win = process.platform === "win32";
const color = process.stdout.isTTY && !process.env.NO_COLOR;
const c = (code) => (s) => (color ? `\x1b[${code}m${s}\x1b[0m` : s);
const bold = c(1), dim = c(2), cyan = c(36), green = c(32), red = c(31), yellow = c(33);

const HELP = `
${bold("create-second-brain")}: set up Second Brain Kit, a memory your AI agents read and keep up to date.

  npx create-second-brain [folder]     copy the kit into folder (default: ./${DEFAULT_FOLDER}) and start the setup
  npx create-second-brain [folder]     on a folder that already has the kit: update it, keep your settings
  options:  --no-setup   only copy the files    --version   --help

Needs Python ${MIN_PYTHON.join(".")} or newer. Nothing is sent anywhere: everything is written on this computer.
More: https://github.com/CristianoSticca/SecondBrainKit
`;

function fail(message, code = 1) {
  console.error(`\n  ${red("✗")} ${message}\n`);
  process.exit(code);
}

function findPython() {
  const candidates = win ? [["py", "-3"], ["python"], ["python3"]] : [["python3"], ["python"]];
  const probe = "import sys; print('%d.%d' % sys.version_info[:2])";
  for (const [cmd, ...pre] of candidates) {
    const r = spawnSync(cmd, [...pre, "-c", probe], { encoding: "utf8" });
    if (r.status !== 0 || !r.stdout) continue;
    const [maj, min] = r.stdout.trim().split(".").map(Number);
    if (maj > MIN_PYTHON[0] || (maj === MIN_PYTHON[0] && min >= MIN_PYTHON[1])) return { cmd, pre, version: `${maj}.${min}` };
  }
  return null;
}

function pythonHelp() {
  const how = process.platform === "darwin"
    ? `On a Mac run ${cyan("xcode-select --install")}, or install it from https://www.python.org/downloads/`
    : win
      ? `Install it from https://www.python.org/downloads/ (tick "Add python.exe to PATH"), then open a new terminal.`
      : `Install it with your package manager, for example ${cyan("sudo apt install python3")}.`;
  return `Python ${MIN_PYTHON.join(".")} or newer is needed and was not found.\n    ${how}`;
}

function main(argv) {
  if (argv.includes("--help") || argv.includes("-h")) { console.log(HELP); return 0; }
  const here = dirname(fileURLToPath(import.meta.url));
  const bundle = JSON.parse(readFileSync(join(here, "..", "kit.json"), "utf8"));
  if (argv.includes("--version") || argv.includes("-v")) { console.log(`${bundle.version} (kit ${bundle.commit})`); return 0; }

  const unknown = argv.filter((a) => a.startsWith("-") && a !== "--no-setup");
  if (unknown.length) fail(`Unknown option ${unknown[0]}. See npx create-second-brain --help`, 2);
  const folders = argv.filter((a) => !a.startsWith("-"));
  if (folders.length > 1) fail("Give at most one folder.", 2);
  const target = resolve(folders[0] || DEFAULT_FOLDER);
  const runSetup = !argv.includes("--no-setup");

  console.log(`\n  ${bold("Second Brain Kit")} ${dim(`${bundle.version} · kit ${bundle.commit}`)}`);

  const python = findPython();
  if (!python) fail(pythonHelp());

  const isKit = existsSync(join(target, "tools", "kit.py"));
  if (existsSync(target) && !isKit && readdirSync(target).length > 0) {
    fail(`${target} is not empty and is not a Second Brain Kit folder. Choose an empty or new folder:\n    npx create-second-brain ${dim("<folder>")}`);
  }

  let written = 0;
  for (const [rel, { mode, data }] of Object.entries(bundle.files)) {
    const dest = resolve(target, rel);
    if (relative(target, dest).startsWith("..") || dest === target) fail(`Refusing to write outside ${target}: ${rel}`);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, Buffer.from(data, "base64"));
    if (!win) chmodSync(dest, mode);
    written++;
  }
  console.log(`  ${green("✓")} ${isKit ? "Kit updated in" : "Kit copied to"} ${target} ${dim(`(${written} files, Python ${python.version})`)}`);

  const py = (args) => spawnSync(python.cmd, [...python.pre, ...args], { cwd: target, stdio: "inherit" }).status ?? 1;
  const brain = win ? `${python.cmd} ${python.pre.concat("tools" + sep + "cli.py").join(" ")}` : "./brain";
  const hasConfig = existsSync(join(target, "kit.config.json"));

  let code = 0;
  if (isKit && hasConfig) {
    console.log(`  ${dim("Your kit.config.json, vault and own modules were left as they are. Reinstalling the instructions…")}\n`);
    code = py(["tools/kit.py", "install"]);
    if (code === 0) code = py(["tools/cli.py", "status"]);
  } else if (runSetup) {
    code = py(["tools/cli.py", "setup"]);
  }

  console.log(dim(`  Kit folder: ${target}`));
  console.log(dim(`  Later, from that folder: ${brain} next · ${brain} add <module> · ${brain} remove <module> · ${brain} status`));
  if (!runSetup && !hasConfig) console.log(`  Next: ${cyan(`cd ${folders[0] || DEFAULT_FOLDER} && ${brain} setup`)}`);
  console.log();
  return code;
}

process.exit(main(process.argv.slice(2)));
