"""The guided second phase of the setup: the steps only the user can do, one at a time.

Each module lists its steps under "guide" in module.json. ./brain next walks the pending ones:
it shows what to do, opens the right page, puts text to paste on the clipboard, then waits for
"done", "skip" or "quit". Done steps are remembered in local/guide.json next to the config, so the
walk can stop and resume at any time.
"""
from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import urllib.parse
import webbrowser
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, Dict, List, Optional

import kit

SHOW_INLINE_LINES = 15


@dataclass
class Step:
    key: str                      # "<module>:<id>", stable across versions
    module: str
    title: str
    how: List[str] = field(default_factory=list)
    open: str = ""
    copy: str = ""                # path relative to the kit root
    say: str = ""                 # a sentence to try in a new agent session


def core_steps(cfg: kit.Config) -> List[Step]:
    vault = str(cfg.vault_path)
    return [
        Step("core:obsidian", "core", "Open the vault in Obsidian",
             ["Install Obsidian if you do not have it (obsidian.md), then open this folder as a vault:",
              vault,
              "If the link does not open it: in Obsidian choose Open folder as vault and pick that folder."],
             open="obsidian://open?path=" + urllib.parse.quote(vault)),
        Step("core:first", "core", "Save your first memory",
             ["Start a new session of your agent in the vault folder (for Claude Code: cd into it and run claude).",
              "Say the sentence below; the agent should save it and tell you where."],
             say="note that I started my second brain today"),
    ]


def module_steps(cfg: kit.Config, available: Dict[str, kit.Module]) -> List[Step]:
    ctx = kit.context(cfg)
    has_recorder = any(available[m].category == "recorder" for m in cfg.modules if m in available)
    steps: List[Step] = []
    for mod_id in cfg.modules:
        mod = available.get(mod_id)
        if mod is None or (mod_id == "meetings" and has_recorder):
            continue
        raw = mod.meta.get("guide") or [{"id": f"step{i + 1}", "title": t}
                                        for i, t in enumerate(mod.meta.get("next_steps", []))]
        for item in raw:
            r = lambda s: kit.render(s, ctx, f"{mod_id}/module.json")  # noqa: E731
            steps.append(Step(f"{mod_id}:{item['id']}", mod_id, r(item["title"]),
                              [r(h) for h in item.get("how", [])], r(item.get("open", "")),
                              item.get("copy", ""), r(item.get("try", ""))))
    return steps


def all_steps(cfg: kit.Config, available: Dict[str, kit.Module]) -> List[Step]:
    return core_steps(cfg) + module_steps(cfg, available)


# ---------------------------------------------------------------- state

def state_path(config: Path) -> Path:
    return config.parent / "local" / "guide.json"


def load_done(config: Path) -> List[str]:
    try:
        return list(json.loads(state_path(config).read_text(encoding="utf-8")).get("done", []))
    except (OSError, ValueError):
        return []


def save_done(config: Path, done: List[str]) -> None:
    p = state_path(config)
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(json.dumps({"done": sorted(set(done))}, indent=2) + "\n", encoding="utf-8")


def pending(cfg: kit.Config, available: Dict[str, kit.Module], config: Path) -> List[Step]:
    done = set(load_done(config))
    return [s for s in all_steps(cfg, available) if s.key not in done]


# ---------------------------------------------------------------- side effects (replaceable in tests)

def to_clipboard(text: str) -> bool:
    if sys.platform == "darwin":
        cmds = [["pbcopy"]]
    elif sys.platform.startswith("win"):
        cmds = [["clip"]]
    else:
        cmds = [["wl-copy"], ["xclip", "-selection", "clipboard"], ["xsel", "--clipboard", "--input"]]
    for cmd in cmds:
        if shutil.which(cmd[0]):
            try:
                subprocess.run(cmd, input=text.encode("utf-8"), check=True, timeout=5)
                return True
            except (OSError, subprocess.SubprocessError):
                continue
    return False


def has_desktop() -> bool:
    # Without a desktop (SSH, a server) Python would fall back to a text browser that takes over the
    # terminal: then the link is only shown.
    if sys.platform.startswith("linux"):
        return bool(os.environ.get("DISPLAY") or os.environ.get("WAYLAND_DISPLAY"))
    return True


def open_page(url: str) -> bool:
    if not has_desktop():
        return False
    try:
        return bool(webbrowser.open(url))
    except webbrowser.Error:
        return False


@dataclass
class Effects:
    interactive: bool
    can_open: bool = field(default_factory=has_desktop)
    open_page: Callable[[str], bool] = open_page
    to_clipboard: Callable[[str], bool] = to_clipboard


# ---------------------------------------------------------------- the walk

def walk(asker, cfg: kit.Config, available: Dict[str, kit.Module], config: Path, ui, effects: Effects,
         include_done: bool = False, only: Optional[List[str]] = None) -> int:
    """ui provides say, bold, dim, cyan, yellow and the OK and ARROW symbols. Returns 0."""
    done = load_done(config)
    steps = all_steps(cfg, available) if include_done else pending(cfg, available, config)
    if only is not None:
        steps = [s for s in steps if s.module in only]
    if not steps:
        ui.say(f"{ui.OK} Nothing left to do by hand. {ui.dim('See every step again: ./brain next --all')}")
        return 0
    names = {m: available[m].meta["name"] for m in available}
    names["core"] = "Your vault"
    ui.say(ui.dim("For each step: press Enter when it is done, s to skip it for now, q to stop. "
                  "Pick up later with ./brain next."))
    finished = skipped = 0
    for i, step in enumerate(steps, 1):
        print()
        mark = f" {ui.dim('(done before)')}" if step.key in done else ""
        print(f"{ui.bold(f'[{i}/{len(steps)}] {step.title}')}  {ui.dim(names.get(step.module, step.module))}{mark}")
        for line in step.how:
            ui.say(line)
        if step.copy:
            show_copy(step, ui, effects)
        if step.say:
            ui.say(f"Say: {ui.cyan(chr(34) + step.say + chr(34))}")
        if step.open:
            ui.say(f"Link: {step.open}")
            if effects.interactive and effects.can_open and asker.yes("Open it now?", True):
                if not effects.open_page(step.open):
                    ui.say(ui.yellow("Could not open it: copy the link above into your browser."))
        answer = asker.raw(f"  {ui.ARROW} Enter when done, s to skip, q to stop: ").strip().lower()
        if asker.ended or answer in ("q", "quit", "stop", "esci"):
            ui.say(ui.dim("Stopped here."))
            break
        if answer in ("s", "skip", "salta", "n", "no"):
            skipped += 1
            continue
        if step.key not in done:
            done.append(step.key)
            save_done(config, done)
        finished += 1
        ui.say(f"{ui.OK} Done")
    left = len(pending(cfg, available, config))
    print()
    if left:
        ui.say(f"{finished} done now, {left} still to do{f' ({skipped} skipped)' if skipped else ''}. "
               f"Continue any time with {ui.cyan('./brain next')}.")
    else:
        ui.say(f"{ui.OK} All set: every step is done.")
    return 0


def show_copy(step: Step, ui, effects: Effects) -> None:
    path = kit.KIT_ROOT / step.copy
    if not path.exists():
        ui.say(ui.yellow(f"{step.copy} is missing: run ./brain status to rebuild, then try again."))
        return
    text = path.read_text(encoding="utf-8")
    lines = text.rstrip("\n").split("\n")
    copied = effects.interactive and effects.to_clipboard(text.rstrip("\n"))
    if len(lines) <= SHOW_INLINE_LINES:
        ui.say(ui.dim("Text to paste:"))
        for ln in lines:
            ui.say(f"  {ui.dim('│')} {ln}")
    else:
        ui.say(f"Text to paste: the whole file {ui.cyan(str(path))} ({len(lines)} lines).")
    if copied:
        ui.say(f"{ui.OK} Copied to the clipboard: paste it with Cmd+V (Ctrl+V on Windows and Linux).")


def summary(cfg: kit.Config, available: Dict[str, kit.Module], config: Path, ui) -> None:
    steps = all_steps(cfg, available)
    done = set(load_done(config))
    left = [s for s in steps if s.key not in done]
    print(f"\n{ui.bold('Steps by hand')}  {ui.dim(f'{len(steps) - len(left)} of {len(steps)} done')}")
    for s in steps:
        mark = ui.OK if s.key in done else ui.dim("○")
        ui.say(f"{mark} {s.title}")
    if left:
        ui.say(f"Next: {ui.cyan('./brain next')} walks you through them one at a time.")
