#!/usr/bin/env python3
"""brain: the friendly terminal front end of Second Brain Kit.

  ./brain setup            guided setup: a few questions, then vault, instructions and next steps
  ./brain add <module>     turn a module on (with what it requires) and install
  ./brain remove <module>  turn a module off and install
  ./brain next             the steps only you can do (connectors, scheduled tasks), one at a time
  ./brain next --all       the same, including the steps already done
  ./brain status           what is on, what is installed, what is left to do
  ./brain modules          every module, with a one-line summary

Standard library only. Colors turn off when the output is not a terminal or NO_COLOR is set.
"""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path
from typing import Callable, Dict, List, Optional

sys.path.insert(0, str(Path(__file__).resolve().parent))
import kit  # noqa: E402
import guide  # noqa: E402

CONFIG = kit.DEFAULT_CONFIG

# ---------------------------------------------------------------- terminal style

COLOR = sys.stdout.isatty() and not os.environ.get("NO_COLOR")


def _c(code: str) -> Callable[[str], str]:
    return (lambda s: f"\033[{code}m{s}\033[0m") if COLOR else (lambda s: s)


bold, dim, green, cyan, yellow, red = _c("1"), _c("2"), _c("32"), _c("36"), _c("33"), _c("31")
OK, ARROW, DOT = green("✓"), cyan("›"), dim("·")


def banner() -> None:
    width = 46
    title = "   Second Brain Kit".ljust(width)
    tagline = "   a memory your AI agents keep up to date".ljust(width)
    print()
    print(cyan("  ╭" + "─" * width + "╮"))
    print(cyan("  │") + bold(title) + cyan("│"))
    print(cyan("  │") + dim(tagline) + cyan("│"))
    print(cyan("  ╰" + "─" * width + "╯"))
    print()


def step(n: int, total: int, title: str) -> None:
    print(f"\n{bold(f'[{n}/{total}]')} {bold(title)}")


def say(text: str = "") -> None:
    print(f"  {text}" if text else "")


# ---------------------------------------------------------------- prompts

def clean_input(value: str) -> str:
    """Drop bytes that are not valid UTF-8 from a typed answer.

    In a terminal without a UTF-8 locale (a bare Docker container, an old SSH session) Backspace can
    delete half of an accented letter. Python then hands back the leftover byte as a lone surrogate,
    which cannot be written to a file. Keep everything that decodes, drop the rest.
    """
    try:
        value.encode("utf-8")
        return value
    except UnicodeEncodeError:
        return value.encode("utf-8", "surrogateescape").decode("utf-8", "ignore")


class Asker:
    """Reads answers from the terminal; tests pass a list of canned answers instead."""

    def __init__(self, answers: Optional[List[str]] = None):
        self.answers = list(answers) if answers is not None else None
        self.ended = False  # True once input ran out: never treat that as a yes to writing files

    def raw(self, prompt: str) -> str:
        if self.answers is not None:
            if not self.answers:
                self.ended = True
            value = clean_input(self.answers.pop(0) if self.answers else "")
            print(f"{prompt}{value}")
            return value
        try:
            value = clean_input(input(prompt))
        except EOFError:
            self.ended = True
            value = ""
        if not sys.stdin.isatty():
            print(value)  # keep piped answers readable in logs
        return value

    def text(self, question: str, default: str = "", hint: str = "") -> str:
        suffix = f" {dim('[' + default + ']')}" if default else ""
        if hint:
            say(dim(hint))
        value = self.raw(f"  {ARROW} {question}{suffix}: ").strip()
        return value or default

    def yes(self, question: str, default: bool = True) -> bool:
        opts = "Y/n" if default else "y/N"
        while True:
            value = self.raw(f"  {ARROW} {question} {dim('[' + opts + ']')}: ").strip().lower()
            if not value:
                return default
            if value in ("y", "yes", "s", "si", "sì"):
                return True
            if value in ("n", "no"):
                return False
            say(yellow("Please answer y or n."))

    def choose(self, question: str, options: List[tuple], default: int = 1) -> str:
        """options: list of (value, label, detail). Returns the chosen value."""
        say(question)
        for i, (_, label, detail) in enumerate(options, 1):
            say(f"  {cyan(str(i))}  {label}  {dim(detail)}")
        while True:
            value = self.raw(f"  {ARROW} Choose {dim('[' + str(default) + ']')}: ").strip()
            if not value:
                return options[default - 1][0]
            if value.isdigit() and 1 <= int(value) <= len(options):
                return options[int(value) - 1][0]
            say(yellow(f"Type a number from 1 to {len(options)}."))

    def many(self, question: str, options: List[tuple]) -> List[str]:
        """Multiple choice by numbers separated by spaces or commas; empty = none."""
        say(question)
        for i, (_, label, detail) in enumerate(options, 1):
            say(f"  {cyan(str(i))}  {label}  {dim(detail)}")
        while True:
            value = self.raw(f"  {ARROW} Numbers separated by spaces {dim('[none]')}: ").replace(",", " ").split()
            if all(v.isdigit() and 1 <= int(v) <= len(options) for v in value):
                return list(dict.fromkeys(options[int(v) - 1][0] for v in value))
            say(yellow(f"Use numbers from 1 to {len(options)}, or press Enter for none."))


# ---------------------------------------------------------------- helpers

def detect_timezone() -> str:
    tz = os.environ.get("TZ")
    if tz and "/" in tz:
        return tz.lstrip(":")
    try:
        link = os.path.realpath("/etc/localtime")
        if "zoneinfo/" in link:
            return link.split("zoneinfo/", 1)[1]
    except OSError:
        pass
    return "UTC"


def detect_language() -> str:
    lang = (os.environ.get("LC_ALL") or os.environ.get("LANG") or "").lower()
    table = {"it": "Italian", "es": "Spanish", "fr": "French", "de": "German", "pt": "Portuguese", "nl": "Dutch"}
    return table.get(lang[:2], "English")


def read_config_dict(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}


def write_config(path: Path, data: dict) -> None:
    path.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def write_temp_config(config: Path, data: dict) -> Path:
    tmp = config.with_name(config.name + ".check")
    write_config(tmp, data)
    return tmp


def install_now(config: Path, global_files: bool = False) -> kit.Build:
    cfg = kit.load_config(config)
    available = kit.load_modules()
    b = kit.build(cfg, available)
    w = kit.Writer(False)
    kit.write_generated(b, w)
    kit.install(cfg, b, w, global_files, Path.home())
    return b


def ui():
    from types import SimpleNamespace
    return SimpleNamespace(say=say, bold=bold, dim=dim, cyan=cyan, yellow=yellow, OK=OK, ARROW=ARROW)


def effects(asker: Asker) -> guide.Effects:
    return guide.Effects(interactive=asker.answers is None and sys.stdin.isatty() and sys.stdout.isatty())


def offer_guide(asker: Asker, config: Path, only: Optional[List[str]] = None) -> None:
    """List the steps only the user can do, then offer to walk through them now."""
    cfg = kit.load_config(config)
    available = kit.load_modules()
    left = [s for s in guide.pending(cfg, available, config) if only is None or s.module in only]
    if not left:
        return
    print(f"\n{bold('Steps only you can do')}  {dim(f'{len(left)} left')}")
    for s in left:
        say(f"{DOT} {s.title}")
    if asker.yes("Go through them now, one at a time?", True) and not asker.ended:
        guide.walk(asker, cfg, available, config, ui(), effects(asker), only=only)
    else:
        say(f"Whenever you are ready: {cyan('./brain next')}")


def ask_settings(asker: Asker, mod: kit.Module, settings: Dict[str, str]) -> None:
    for key, what in mod.settings.items():
        if key in kit.ROUTINE_DEFAULTS:
            settings[key] = asker.text(what, settings.get(key, kit.ROUTINE_DEFAULTS[key]))
            continue
        tries = 0
        while not settings.get(key):
            if tries == 3 or asker.ended:
                raise kit.KitError(f"{mod.meta['name']} needs this to work: {what}. Nothing was changed.")
            if tries:
                say(yellow("This one is required."))
            settings[key] = asker.text(what)
            tries += 1


def save_and_install(config: Path, data: dict, global_files: bool = False) -> kit.Build:
    """Write the configuration only if it builds; otherwise put the previous one back."""
    previous = config.read_text(encoding="utf-8") if config.exists() else None
    write_config(config, data)
    try:
        return install_now(config, global_files)
    except kit.KitError:
        if previous is None:
            config.unlink()
        else:
            config.write_text(previous, encoding="utf-8")
        raise


def with_requirements(mod_id: str, available: Dict[str, kit.Module]) -> List[str]:
    order, todo = [], [mod_id]
    while todo:
        current = todo.pop()
        if current in order:
            continue
        order.insert(0, current)
        todo.extend(available[current].requires)
    return order


# ---------------------------------------------------------------- commands

def cmd_setup(asker: Asker, config: Path = CONFIG, install: bool = True) -> int:
    available = kit.load_modules()
    old = read_config_dict(config)
    banner()
    say("A few questions, about two minutes. Press Enter to accept the suggestion in brackets.")
    say("Nothing is sent anywhere: the kit writes files on this computer only.")
    total = 5

    step(1, total, "Your assistant")
    say(dim("Agents will recognize this name as \"my second brain\". Leave it empty for no name."))
    name = asker.text("Name", old.get("assistant_name", ""))
    language = asker.text("Language for answers and notes", old.get("language", detect_language()))
    timezone = asker.text("Time zone", old.get("timezone", detect_timezone()))

    step(2, total, "Your vault")
    default_vault = old.get("vault_path", str(Path.home() / "SecondBrain"))
    vault = Path(os.path.expanduser(asker.text("Folder", default_vault,
                                               "A new empty folder, or an Obsidian vault you already use.")))
    adopt = vault.exists() and any(p for p in vault.iterdir() if p.name != ".DS_Store")
    if adopt:
        say(yellow("This folder already has notes. The kit will add its folders and files next to them"))
        say(yellow("and will not change or delete anything you have."))
        if not asker.yes("Use this vault?"):
            say("Setup stopped. Run ./brain setup again with another folder.")
            return 1

    step(3, total, "Tasks")
    tasks = asker.choose("Where should your tasks live?", [
        ("tasks-obsidian", "In the vault", "no account, simplest start"),
        ("tasks-liberamente", "In LiberaMente", "task app on web and phone, inbox and reviews"),
        ("", "Nowhere yet", "you can add it later"),
    ], 2 if "tasks-liberamente" in old.get("modules", []) else 1)

    step(4, total, "Meetings and voice")
    recorders = asker.many("What do you record? (optional, pick any)", [
        ("recorder-google-meet", "Google Meet with Gemini notes", "needs Google Workspace"),
        ("recorder-wispr-flow", "Wispr Flow", "calls and in-person meetings on your computer"),
        ("recorder-plaud", "Plaud", "device for meetings, phone calls and voice memos"),
    ])

    step(5, total, "Rhythm and reach")
    extras = []
    if asker.yes("Daily routines: morning briefing and evening wrap-up?", True):
        extras.append("routines")
    if asker.yes("Google context snapshot for briefings (agenda and mail, via Apps Script)?", False):
        extras.append("google-context")
    if asker.yes("Access from your phone with the computer off (advanced, needs Cloudflare and GitHub)?", False):
        extras.append("remote-access")

    modules: List[str] = []
    for mod_id in ([tasks] if tasks else []) + recorders + extras:
        for needed in with_requirements(mod_id, available):
            if needed not in modules:
                modules.append(needed)
    settings = dict(old.get("settings", {}))
    needs_settings = [available[m] for m in modules if available[m].settings]
    if needs_settings:
        print(f"\n{bold('A few details')}")
        for mod in needs_settings:
            ask_settings(asker, mod, settings)
    settings = {k: v for k, v in settings.items()
                if any(k in available[m].settings for m in modules)}

    print(f"\n{bold('Summary')}")
    say(f"Assistant  {name or dim('no name')}")
    say(f"Language   {language} {DOT} {timezone}")
    say(f"Vault      {vault}{dim(' (existing)') if adopt else ''}")
    say(f"Modules    {', '.join(modules) or dim('none, just the core')}")
    global_files = asker.yes("Also make Claude Code and Codex read it in every project (adds a marked block to "
                             "~/.claude/CLAUDE.md and ~/.codex/AGENTS.md)?", False)
    if not asker.yes("Create everything now?", True) or asker.ended:
        say("Nothing written." + (" The answers ended before the last question." if asker.ended else ""))
        return 1

    data = {"assistant_name": name, "language": language, "timezone": timezone,
            "vault_path": str(vault), "modules": modules, "settings": settings}
    check = write_temp_config(config, data)
    try:
        kit.build(kit.load_config(check), available)  # refuse before touching the vault if something is missing
    finally:
        check.unlink()
    write_config(config, data)
    print()
    say(f"{OK} Saved {config.name}")
    if not install:
        return 0
    cfg = kit.load_config(config)
    w = kit.Writer(False)
    if adopt:
        kit.adopt_vault(vault, w)
    else:
        kit.init_vault(vault, cfg, w)
    say(f"{OK} Vault ready at {vault}")
    b = install_now(config, global_files)
    say(f"{OK} Instructions installed {dim('(version ' + b.version + ')')}")
    offer_guide(asker, config)
    print()
    say(f"Change your mind any time: {cyan('./brain add <module>')} or {cyan('./brain remove <module>')}.\n")
    return 0


def cmd_add(asker: Asker, mod_id: str, config: Path = CONFIG) -> int:
    available = kit.load_modules()
    if mod_id not in available:
        say(red(f"Unknown module '{mod_id}'.") + " See ./brain modules")
        return 2
    data = read_config_dict(config)
    if not data:
        say("No configuration yet: run ./brain setup first.")
        return 2
    modules = data.setdefault("modules", [])
    added = [m for m in with_requirements(mod_id, available) if m not in modules]
    if not added:
        say(f"{OK} {mod_id} is already on.")
        return 0
    for m in added:
        for other in available[m].conflicts:
            if other in modules:
                say(yellow(f"{m} replaces {other}."))
                modules.remove(other)
    settings = data.setdefault("settings", {})
    for m in added:
        ask_settings(asker, available[m], settings)
    modules.extend(added)
    b = save_and_install(config, data)
    for m in added:
        say(f"{OK} {available[m].meta['name']} is on")
    say(dim(f"Instructions updated (version {b.version}). Start a new agent session to use them."))
    offer_guide(asker, config, only=added)
    return 0


def cmd_remove(mod_id: str, config: Path = CONFIG) -> int:
    available = kit.load_modules()
    data = read_config_dict(config)
    modules = data.get("modules", [])
    if mod_id not in modules:
        say(f"{mod_id} is not on.")
        return 0
    dependents = [m for m in modules if mod_id in available.get(m, kit.Module(m, Path(), {})).requires]
    if dependents:
        say(yellow(f"{mod_id} is needed by {', '.join(dependents)}. Remove those first."))
        return 1
    modules.remove(mod_id)
    b = save_and_install(config, data)
    say(f"{OK} {available[mod_id].meta['name']} is off {dim('(version ' + b.version + ')')}")
    say(dim("Your notes stay where they are."))
    return 0


def cmd_status(config: Path = CONFIG) -> int:
    if not config.exists():
        say("No configuration yet: run ./brain setup")
        return 1
    cfg = kit.load_config(config)
    available = kit.load_modules()
    print(f"\n{bold('Second brain')}  {cfg.assistant_name or dim('no name')}  {dim(str(cfg.vault_path))}")
    try:
        b = kit.build(cfg, available)
    except kit.KitError as exc:
        say(red(str(exc)))
        return 2
    installed = cfg.vault_path / kit.KIT_DIR_IN_VAULT / "INSTRUCTIONS.md"
    if not installed.exists():
        say(yellow("Not installed yet: run ./brain setup or python3 tools/kit.py install"))
    elif f"Version: {b.version}" not in installed.read_text(encoding="utf-8"):
        say(yellow("The vault has an older build: run python3 tools/kit.py install"))
    else:
        say(f"{OK} Instructions installed {dim('(version ' + b.version + ')')}")
    for mod in available.values():
        mark = OK if mod.id in cfg.modules else dim("○")
        say(f"{mark} {mod.id:<22} {dim(mod.meta.get('summary', ''))}")
    guide.summary(cfg, available, config, ui())
    print()
    return 0


def cmd_next(asker: Asker, config: Path = CONFIG, include_done: bool = False) -> int:
    if not config.exists():
        say("No configuration yet: run ./brain setup")
        return 1
    cfg = kit.load_config(config)
    available = kit.load_modules()
    kit.build(cfg, available)  # stops with a clear error if the configuration is incomplete
    install_now(config)        # so the texts to paste in generated/ are current
    print(f"\n{bold('Steps only you can do')}")
    return guide.walk(asker, cfg, available, config, ui(), effects(asker), include_done=include_done)


def cmd_modules() -> int:
    for mod in kit.load_modules().values():
        say(f"{cyan(mod.id):<22} {mod.meta.get('level', ''):<13} {mod.meta.get('summary', '')}")
    return 0


def main(argv: Optional[List[str]] = None) -> int:
    argv = list(sys.argv[1:] if argv is None else argv)
    if not argv or argv[0] in ("-h", "--help", "help"):
        print(__doc__)
        return 0
    command, rest = argv[0], argv[1:]
    asker = Asker()
    try:
        if command == "setup":
            return cmd_setup(asker)
        if command in ("add", "remove") and len(rest) == 1:
            return cmd_add(asker, rest[0]) if command == "add" else cmd_remove(rest[0])
        if command == "status":
            return cmd_status()
        if command in ("next", "guide") and rest in ([], ["--all"]):
            return cmd_next(asker, include_done=rest == ["--all"])
        if command == "modules":
            return cmd_modules()
    except kit.KitError as exc:
        say(red(f"Error: {exc}"))
        return 2
    except KeyboardInterrupt:
        print()
        say("Stopped. Nothing else was written.")
        return 130
    print(__doc__)
    return 2


if __name__ == "__main__":
    sys.exit(main())
