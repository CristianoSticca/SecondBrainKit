# Guided setup with your agent

Use this when you prefer to set up by chatting instead of typing in a terminal. Open this folder with your agent (Claude Code, Claude Desktop or Cowork with folder access, Codex, Cursor) and say: **"set up my second brain following SETUP.md"**.

---

## Instructions for the agent

You are helping the user create their second brain with this kit. Work in this folder. Ask one group of questions at a time, in the user's language, and suggest a default for each. Do not install anything, sign in anywhere or change files outside this folder and the vault folder the user picks.

1. **Explain in two sentences** what will happen: a vault folder with notes, instructions that every agent reads, and optional modules. Nothing is sent anywhere by the kit.
2. **Assistant:** ask for a name for their second brain, or none. Ask the language for answers and notes, and the time zone (suggest the system one).
3. **Vault:** ask where it should live (default `~/SecondBrain`). If the folder already has notes, say that the kit only adds its folders and files and never changes theirs, and ask for confirmation.
4. **Modules:** run `python3 tools/kit.py modules` and present the choices in plain words:
   - tasks: in the vault (`tasks-obsidian`), in LiberaMente (`tasks-liberamente`), or none yet;
   - recordings: Google Meet, Wispr Flow, Plaud (each `recorder-*` needs `meetings`);
   - daily routines (`routines`), Google context snapshot (`google-context`), phone access (`remote-access`, advanced).
   Ask for the settings a chosen module lists in its `module.json`.
5. **Summary:** show what you will create and ask for a yes.
6. **Create:** write `kit.config.json` (same shape as `kit.config.example.json`). Then run `python3 tools/kit.py init` for a new vault, or skip it for an existing one, and run `python3 tools/kit.py install`. Ask before adding `--global`, which edits `~/.claude/CLAUDE.md` and `~/.codex/AGENTS.md` inside a marked block.
7. **Check:** run `python3 tools/kit.py check` and report the result truthfully.
8. **Steps by hand:** go through the `guide` steps of each enabled module in `module.json`, one at a time: say what to do, give the link in `open`, show the text of the file in `copy` for them to paste, and wait for them to confirm before the next step. Let them skip any step. Tell them that `./brain next` in a terminal walks the same steps and remembers which are done.
9. **First memory:** suggest they open a new agent session in the vault and say "note that I started my second brain today".

If a command fails, show the error, fix the configuration with the user, and run it again. Never claim a step worked without its output.
