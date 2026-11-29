import io
import json
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))

import cli  # noqa: E402
import guide  # noqa: E402
import kit  # noqa: E402

cli.COLOR = False


class GuideTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp = Path(self._tmp.name)
        self.config = self.tmp / "kit.config.json"
        self.home = mock.patch.object(Path, "home", return_value=self.tmp / "home")
        self.home.start()
        self.available = kit.load_modules()

    def tearDown(self):
        self.home.stop()
        self._tmp.cleanup()

    def setup_kit(self, modules):
        data = {"assistant_name": "Nova", "language": "English", "timezone": "Europe/Rome",
                "vault_path": str(self.tmp / "vault"), "modules": modules,
                "settings": {"google_meet_export_dir": "/x/export", "google_context_dir": "/x/context"}}
        cli.write_config(self.config, data)
        cfg = kit.load_config(self.config)
        kit.init_vault(cfg.vault_path, cfg, kit.Writer(False))
        cli.install_now(self.config)
        return cfg

    def walk(self, cfg, answers, **kw):
        out = io.StringIO()
        effects = guide.Effects(interactive=False)
        with redirect_stdout(out):
            guide.walk(cli.Asker(answers), cfg, self.available, self.config, cli.ui(), effects, **kw)
        return out.getvalue()

    def test_every_module_guide_is_valid_and_renders(self):
        for mod in self.available.values():
            steps = mod.meta.get("guide")
            self.assertTrue(steps, f"{mod.id} has no guide")
            ids = [s["id"] for s in steps]
            self.assertEqual(len(ids), len(set(ids)), mod.id)
            for s in steps:
                self.assertTrue(s.get("title"), mod.id)
                self.assertLessEqual(set(s), {"id", "title", "how", "open", "copy", "try"}, mod.id)
                if s.get("copy") and not s["copy"].startswith("generated/"):
                    self.assertTrue((ROOT / s["copy"]).exists(), s["copy"])
        cfg = self.setup_kit([m for m in self.available if m != "tasks-obsidian"])  # all but the conflicting one
        for step in guide.module_steps(cfg, self.available):
            text = " ".join([step.title, step.open, step.say] + step.how)
            self.assertNotIn("{{", text, step.key)

    def test_done_skip_and_quit_are_remembered(self):
        cfg = self.setup_kit(["tasks-obsidian", "routines"])
        total = len(guide.all_steps(cfg, self.available))
        out = self.walk(cfg, ["", "s", "", "q"])
        self.assertIn("Stopped here", out)
        self.assertEqual(guide.load_done(self.config), ["core:obsidian", "tasks-obsidian:try"])
        left = guide.pending(cfg, self.available, self.config)
        self.assertEqual(len(left), total - 2)
        self.assertEqual(left[0].key, "core:first")  # the skipped one comes back first

    def test_copy_step_shows_the_text_to_paste(self):
        cfg = self.setup_kit(["routines"])
        out = self.walk(cfg, [], only=["routines"])
        self.assertIn("Text to paste", out)
        self.assertIn("_kit/INSTRUCTIONS.md", out)  # the routine prompt itself
        self.assertIn("every day at 09:00", out)

    def test_meetings_step_hidden_when_a_recorder_is_on(self):
        cfg = self.setup_kit(["meetings", "recorder-plaud"])
        keys = [s.key for s in guide.all_steps(cfg, self.available)]
        self.assertNotIn("meetings:recorder", keys)
        self.assertIn("recorder-plaud:connector", keys)

    def test_next_command_and_status_summary(self):
        self.setup_kit(["tasks-obsidian"])
        out = io.StringIO()
        with redirect_stdout(out):
            cli.cmd_next(cli.Asker(["", "", ""]), self.config)
            cli.cmd_status(self.config)
            cli.cmd_next(cli.Asker(["q"]), self.config)
        text = out.getvalue()
        self.assertIn("All set", text)
        self.assertIn("3 of 3 done", text)
        self.assertIn("Nothing left to do by hand", text)

    def test_end_of_input_never_marks_a_step_done(self):
        cfg = self.setup_kit(["tasks-obsidian"])
        self.walk(cfg, [])
        self.assertEqual(guide.load_done(self.config), [])

    def test_interactive_opens_the_page_and_copies_the_text(self):
        cfg = self.setup_kit(["tasks-liberamente", "routines"])
        opened, copied = [], []
        effects = guide.Effects(interactive=True, can_open=True,
                                open_page=lambda u: opened.append(u) or True,
                                to_clipboard=lambda t: copied.append(t) or True)
        out = io.StringIO()
        with redirect_stdout(out):
            guide.walk(cli.Asker(["y", "", "y", "", "q"]), cfg, self.available, self.config, cli.ui(),
                       effects, only=["tasks-liberamente", "routines"])
        self.assertEqual(opened, ["https://www.liberamente.app", "https://claude.ai/settings/connectors"])
        self.assertEqual(copied, ["https://www.liberamente.app/api/mcp"])  # the custom connector address
        self.assertIn("Add custom connector", out.getvalue())
        copied.clear()
        with redirect_stdout(out):
            guide.walk(cli.Asker(["", "q"]), cfg, self.available, self.config, cli.ui(), effects, only=["routines"])
        self.assertEqual(len(copied), 2)  # shown before each answer: morning, then evening
        self.assertIn("morning routine", copied[0])
        self.assertIn("Copied to the clipboard", out.getvalue())


if __name__ == "__main__":
    unittest.main()
