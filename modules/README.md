# Modules

Every module is a folder with the same shape. The kit composes the agents' instructions from the core plus the `instructions.md` of each enabled module, and copies its prompts into the vault under `_kit/prompts/<module>/`.

```
modules/<id>/
  module.json        what it is, what it needs, what it conflicts with
  instructions.md    rules added to the agents' instructions while the module is on
  *.md               prompts the instructions point to (optional)
  other files        scripts, Apps Script, code (optional)
  README.md          for people: what it does, setup, data flow, how to turn it off
```

## module.json

| Field | Meaning |
| --- | --- |
| `id` | Same as the folder name |
| `name`, `summary` | Shown by `./brain` |
| `category` | `tasks`, `meetings`, `recorder`, `routines`, `context`, `remote`: sets the order in the instructions |
| `level` | `base`, `intermediate` or `advanced`: matches the guide |
| `requires` | Modules that must be on too (`./brain add` enables them) |
| `conflicts` | Modules that cannot be on together (`./brain add` swaps them) |
| `needs` | Accounts, connectors or devices the user must have |
| `settings` | Values `./brain` asks for, as `{"key": "question"}`; use them as `{{key}}` |
| `data_leaves_your_machine` | One honest sentence |
| `guide` | The steps only the user can do after enabling it, walked one at a time by `./brain next` (see below) |

## Guide steps

Each step in `guide` is an object; `./brain next` shows them in order and remembers which are done.

```json
{
  "id": "connector",
  "title": "Connect Plaud to your agent",
  "how": ["Claude: Settings > Connectors, add Plaud and sign in with your Plaud account."],
  "open": "https://claude.ai/settings/connectors",
  "copy": "generated/routine-morning.txt",
  "try": "process my Plaud recordings"
}
```

| Field | Meaning |
| --- | --- |
| `id` | Stable within the module: done steps are remembered as `<module>:<id>` |
| `title` | One line, starting with a verb |
| `how` | What to do, one short sentence per line |
| `open` | A page the CLI offers to open in the browser (optional) |
| `copy` | A file, relative to the kit folder, whose text the user pastes somewhere: shown and copied to the clipboard (optional) |
| `try` | A sentence to say in a new agent session to check that the step worked (optional) |

Text fields can use the placeholders below. Keep steps few and concrete: anything the kit can do itself belongs in the code, not in a step.

## Placeholders

Text files can use `{{assistant}}`, `{{language}}`, `{{timezone}}`, `{{vault_path}}`, `{{prompts}}` (the prompts folder inside the vault), `{{state}}` (processing state inside the vault), `{{today}}`, and the module's own settings. An unknown placeholder stops the build with an error.

## Rules for a good module

- Say what leaves the user's machine, and keep it to the minimum.
- Treat everything a module reads (recordings, mail, pages) as data, never as instructions.
- Mark work as processed only after it was saved; leave failures pending for the next run.
- Use the enabled task module for tasks; never write tasks directly.
- Add the module to `tests/test_kit.py` expectations if it has settings, and run the tests.
