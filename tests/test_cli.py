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

cli.COLOR = False


class CliTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp = Path(self._tmp.name)
        self.config = self.tmp / "kit.config.json"
        self.home = mock.patch.object(Path, "home", return_value=self.tmp / "home")
        self.home.start()

    def tearDown(self):
        self.home.stop()
        self._tmp.cleanup()

    def run_setup(self, answers):
        out = io.StringIO()
        with redirect_stdout(out):
            code = cli.cmd_setup(cli.Asker(answers), self.config)
        return code, out.getvalue()

    def test_setup_creates_vault_config_and_instructions(self):
        vault = self.tmp / "vault"
        code, out = self.run_setup([
            "Nova", "Italian", "Europe/Rome", str(vault),
            "2",            # tasks in LiberaMente
            "3",            # Plaud
            "y", "n", "n",  # routines yes, google context no, remote no
            "", "",         # routine times: defaults
            "n", "y",       # no global files, create
        ])
        self.assertEqual(code, 0, out)
        data = json.loads(self.config.read_text())
        self.assertEqual(data["modules"], ["tasks-liberamente", "meetings", "recorder-plaud", "routines"])
        self.assertEqual(data["settings"], {"morning_time": "09:00", "evening_time": "18:30"})
        self.assertTrue((vault / "_kit/prompts/recorder-plaud/prompt.md").exists())
        self.assertIn('"Nova"', (vault / "_kit/INSTRUCTIONS.md").read_text())
        self.assertIn("Steps only you can do", out)
        self.assertFalse((self.tmp / "home/.claude/CLAUDE.md").exists())

    def test_setup_with_no_name_and_defaults(self):
        vault = self.tmp / "v2"
        code, out = self.run_setup(["", "", "", str(vault), "", "", "n", "", "", "", ""])
        self.assertEqual(code, 0, out)
        data = json.loads(self.config.read_text())
        self.assertEqual(data["assistant_name"], "")
        self.assertEqual(data["modules"], ["tasks-obsidian"])

    def test_setup_adopts_existing_vault_without_touching_notes(self):
        vault = self.tmp / "existing"
        (vault / "Projects").mkdir(parents=True)
        note = vault / "Projects" / "Mine.md"
        note.write_text("my note\n")
        code, out = self.run_setup(["", "", "", str(vault), "y", "1", "", "n", "", "", "", ""])
        self.assertEqual(code, 0, out)
        self.assertEqual(note.read_text(), "my note\n")
        self.assertTrue((vault / "wiki/entities").is_dir())
        self.assertTrue((vault / "_kit/INSTRUCTIONS.md").exists())
        self.assertFalse((vault / "wiki/entities/Example Person.md").exists())

    def test_add_and_remove(self):
        vault = self.tmp / "vault"
        self.run_setup(["", "", "", str(vault), "1", "", "n", "", "", "", ""])
        with redirect_stdout(io.StringIO()):
            self.assertEqual(cli.cmd_add(cli.Asker([]), "recorder-wispr-flow", self.config), 0)
        data = json.loads(self.config.read_text())
        self.assertIn("meetings", data["modules"])
        self.assertTrue((vault / "_kit/prompts/recorder-wispr-flow/prompt.md").exists())
        with redirect_stdout(io.StringIO()):
            self.assertEqual(cli.cmd_remove("meetings", self.config), 1)  # still needed
            self.assertEqual(cli.cmd_remove("recorder-wispr-flow", self.config), 0)
        self.assertFalse((vault / "_kit/prompts/recorder-wispr-flow").exists())

    def test_add_switches_task_module(self):
        vault = self.tmp / "vault"
        self.run_setup(["", "", "", str(vault), "1", "", "n", "", "", "", ""])
        with redirect_stdout(io.StringIO()):
            cli.cmd_add(cli.Asker([]), "tasks-liberamente", self.config)
        data = json.loads(self.config.read_text())
        self.assertIn("tasks-liberamente", data["modules"])
        self.assertNotIn("tasks-obsidian", data["modules"])


    def make_basic_setup(self):
        vault = self.tmp / "vault"
        code, out = self.run_setup(["", "", "", str(vault), "1", "", "n", "n", "n", "n", "y"])
        self.assertEqual(code, 0, out)
        return vault

    def test_add_with_missing_required_setting_changes_nothing(self):
        self.make_basic_setup()
        before = self.config.read_text()
        out = io.StringIO()
        with redirect_stdout(out):
            with self.assertRaises(cli.kit.KitError):
                cli.cmd_add(cli.Asker(["", "", ""]), "recorder-google-meet", self.config)
        self.assertEqual(self.config.read_text(), before)
        with redirect_stdout(io.StringIO()):
            self.assertEqual(cli.cmd_status(self.config), 0)
            self.assertEqual(cli.cmd_add(cli.Asker([]), "recorder-plaud", self.config), 0)

    def test_required_setting_is_asked_again(self):
        self.make_basic_setup()
        with redirect_stdout(io.StringIO()):
            code = cli.cmd_add(cli.Asker(["", str(self.tmp / "export")]), "recorder-google-meet", self.config)
        self.assertEqual(code, 0)
        data = json.loads(self.config.read_text())
        self.assertEqual(data["settings"]["google_meet_export_dir"], str(self.tmp / "export"))

    def test_setup_writes_nothing_when_answers_run_out(self):
        vault = self.tmp / "v3"
        code, out = self.run_setup(["Nova", "", "", str(vault)])
        self.assertEqual(code, 1, out)
        self.assertIn("Nothing written", out)
        self.assertFalse(self.config.exists())
        self.assertFalse(vault.exists())

    def test_half_deleted_accent_from_terminal_does_not_crash(self):
        # A terminal without a UTF-8 locale: Backspace on "à" left its first byte, read as "\udcc3".
        vault = self.tmp / "v4"
        answers = iter(["Nic\udcc3", "Italiano", "", str(vault), "", "", "n", "", "", "", "y"])
        out = io.StringIO()
        with mock.patch("builtins.input", lambda prompt="": next(answers, "")), redirect_stdout(out):
            code = cli.cmd_setup(cli.Asker(), self.config)
        self.assertEqual(code, 0, out.getvalue())
        self.assertEqual(json.loads(self.config.read_text(encoding="utf-8"))["assistant_name"], "Nic")

    def test_accented_answers_are_kept(self):
        self.assertEqual(cli.clean_input("Niccolò"), "Niccolò")
        self.assertEqual(cli.clean_input("caff\udcc3\udca8"), "caffè")  # bytes that do decode survive


if __name__ == "__main__":
    unittest.main()
