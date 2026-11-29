import json
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))

import kit  # noqa: E402

TODAY = "2026-01-15"


def make_config(tmp: Path, **overrides) -> Path:
    data = {
        "assistant_name": "",
        "language": "English",
        "timezone": "Europe/London",
        "vault_path": str(tmp / "vault"),
        "modules": ["tasks-obsidian"],
        "settings": {},
    }
    data.update(overrides)
    path = tmp / "kit.config.json"
    path.write_text(json.dumps(data), encoding="utf-8")
    return path


class KitTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp = Path(self._tmp.name)
        self.modules = kit.load_modules()

    def tearDown(self):
        self._tmp.cleanup()

    def cfg(self, **overrides):
        return kit.load_config(make_config(self.tmp, **overrides))

    # ---- modules

    def test_every_module_is_complete(self):
        self.assertGreaterEqual(len(self.modules), 9)
        for mod in self.modules.values():
            for name in ("README.md", "instructions.md"):
                self.assertTrue((mod.path / name).exists(), f"{mod.id} lacks {name}")
            for key in ("name", "summary", "category", "level", "data_leaves_your_machine"):
                self.assertIn(key, mod.meta, f"{mod.id} lacks {key}")
            for dep in mod.requires + mod.conflicts:
                self.assertIn(dep, self.modules, f"{mod.id} references unknown {dep}")

    def test_every_module_builds_alone_with_its_requirements(self):
        settings = {"google_meet_export_dir": "/tmp/export", "google_context_dir": "/tmp/context"}
        for mod in self.modules.values():
            mods = mod.requires + [mod.id]
            b = kit.build(self.cfg(modules=mods, settings=settings), self.modules, TODAY)
            self.assertNotIn("{{", b.instructions)
            for text in b.prompts.values():
                self.assertNotIn("{{", text)

    def test_missing_requirement_is_reported(self):
        with self.assertRaisesRegex(kit.KitError, "requires 'meetings'"):
            kit.build(self.cfg(modules=["recorder-plaud"]), self.modules, TODAY)

    def test_conflicting_task_modules_are_reported(self):
        with self.assertRaisesRegex(kit.KitError, "cannot be enabled together"):
            kit.build(self.cfg(modules=["tasks-obsidian", "tasks-liberamente"]), self.modules, TODAY)

    def test_missing_setting_is_reported(self):
        with self.assertRaisesRegex(kit.KitError, "google_meet_export_dir"):
            kit.build(self.cfg(modules=["meetings", "recorder-google-meet"]), self.modules, TODAY)

    def test_unknown_module_is_reported(self):
        with self.assertRaisesRegex(kit.KitError, "unknown module 'nope'"):
            kit.build(self.cfg(modules=["nope"]), self.modules, TODAY)

    # ---- naming

    def test_named_assistant(self):
        b = kit.build(self.cfg(assistant_name="Nova"), self.modules, TODAY)
        self.assertIn('"Nova", including plausible voice variants', b.instructions)

    def test_no_name_leaves_no_empty_line_in_the_list(self):
        b = kit.build(self.cfg(), self.modules, TODAY)
        self.assertNotIn("voice variants", b.instructions)
        core = b.instructions.split("# Core working agreements", 1)[1].split("\n# ", 1)[0]
        bullets = [ln for ln in core.strip().splitlines()]
        self.assertTrue(all(ln.startswith("- ") for ln in bullets), bullets)

    def test_bad_assistant_name_is_refused(self):
        with self.assertRaises(kit.KitError):
            self.cfg(assistant_name="{{evil}}")

    # ---- build output

    def test_only_enabled_modules_are_included(self):
        b = kit.build(self.cfg(modules=["tasks-liberamente"]), self.modules, TODAY)
        self.assertIn("# Tasks: LiberaMente", b.instructions)
        self.assertNotIn("# Tasks: Obsidian", b.instructions)
        self.assertNotIn("# Meetings", b.instructions)
        self.assertEqual(b.prompts, {})

    def test_version_changes_with_modules(self):
        a = kit.build(self.cfg(), self.modules, TODAY).version
        b = kit.build(self.cfg(modules=["tasks-liberamente"]), self.modules, TODAY).version
        self.assertNotEqual(a, b)

    def test_routines_produce_scheduled_prompts(self):
        b = kit.build(self.cfg(modules=["routines"]), self.modules, TODAY)
        self.assertIn("routine-morning.txt", b.extras)
        self.assertIn("09:00", b.instructions)

    # ---- init and install

    def test_init_creates_vault_and_refuses_non_empty_folder(self):
        cfg = self.cfg(assistant_name="Nova")
        kit.init_vault(cfg.vault_path, cfg, kit.Writer(False), TODAY)
        self.assertTrue((cfg.vault_path / "index.md").exists())
        note = (cfg.vault_path / "wiki/concepts/How this vault works.md").read_text()
        self.assertIn('called "Nova"', note)
        self.assertNotIn("{{", note)
        with self.assertRaises(kit.KitError):
            kit.init_vault(cfg.vault_path, cfg, kit.Writer(False), TODAY)

    def test_install_writes_kit_folder_and_pointers(self):
        cfg = self.cfg(modules=["tasks-obsidian", "meetings", "recorder-plaud"])
        kit.init_vault(cfg.vault_path, cfg, kit.Writer(False), TODAY)
        b = kit.build(cfg, self.modules, TODAY)
        kit.install(cfg, b, kit.Writer(False), False, self.tmp / "home")
        v = cfg.vault_path
        self.assertIn(b.version, (v / "_kit/INSTRUCTIONS.md").read_text())
        self.assertTrue((v / "_kit/prompts/recorder-plaud/prompt.md").exists())
        self.assertIn("@_kit/INSTRUCTIONS.md", (v / "CLAUDE.md").read_text())
        self.assertFalse((self.tmp / "home/.claude/CLAUDE.md").exists())

    def test_install_removes_prompts_of_disabled_modules(self):
        cfg = self.cfg(modules=["meetings", "recorder-plaud"])
        kit.init_vault(cfg.vault_path, cfg, kit.Writer(False), TODAY)
        kit.install(cfg, kit.build(cfg, self.modules, TODAY), kit.Writer(False), False, self.tmp)
        cfg2 = self.cfg(modules=["tasks-obsidian"])
        kit.install(cfg2, kit.build(cfg2, self.modules, TODAY), kit.Writer(False), False, self.tmp)
        self.assertFalse((cfg.vault_path / "_kit/prompts/recorder-plaud/prompt.md").exists())

    def test_install_keeps_users_own_claude_md(self):
        cfg = self.cfg()
        kit.init_vault(cfg.vault_path, cfg, kit.Writer(False), TODAY)
        own = cfg.vault_path / "CLAUDE.md"
        own.write_text("# My own rules\nBe brief.\n")
        b = kit.build(cfg, self.modules, TODAY)
        kit.install(cfg, b, kit.Writer(False), False, self.tmp)
        kit.install(cfg, b, kit.Writer(False), False, self.tmp)
        text = own.read_text()
        self.assertTrue(text.startswith("# My own rules\nBe brief.\n"))
        self.assertEqual(text.count(kit.MARK_START), 1)

    def test_global_install_is_idempotent_and_preserves_content(self):
        cfg = self.cfg()
        kit.init_vault(cfg.vault_path, cfg, kit.Writer(False), TODAY)
        home = self.tmp / "home"
        (home / ".claude").mkdir(parents=True)
        (home / ".claude/CLAUDE.md").write_text("Existing global rule.\n")
        b = kit.build(cfg, self.modules, TODAY)
        kit.install(cfg, b, kit.Writer(False), True, home)
        w = kit.Writer(False)
        kit.install(cfg, b, w, True, home)
        self.assertEqual(w.actions, [])
        text = (home / ".claude/CLAUDE.md").read_text()
        self.assertTrue(text.startswith("Existing global rule.\n"))
        self.assertIn("_kit/INSTRUCTIONS.md", text)

    def test_dry_run_writes_nothing(self):
        cfg = self.cfg()
        w = kit.Writer(True)
        kit.init_vault(cfg.vault_path, cfg, w, TODAY)
        self.assertTrue(w.actions)
        self.assertFalse(cfg.vault_path.exists())


if __name__ == "__main__":
    unittest.main()
