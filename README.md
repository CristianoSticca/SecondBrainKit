# Second Brain Kit

**A memory your AI agents read and keep up to date.** Second Brain Kit turns a folder of Markdown notes into a shared, long-term memory for Claude, Codex, Cursor and any agent that reads files. Decisions, people, projects, meetings and ideas get saved while you work, and every new session starts from what you already know instead of from zero.

It is plug and play: a small core you can set up in a few minutes, plus optional modules you switch on one at a time.

```sh
npx create-second-brain
```

That copies the kit into `./second-brain-kit` and starts the setup. It needs Node.js 18+ (for `npx`) and Python 3.9+. Without Node, clone the repository instead:

```sh
git clone https://github.com/CristianoSticca/SecondBrainKit.git
cd SecondBrainKit
./brain setup
```

The setup asks five groups of questions (name, vault, tasks, recordings, routines), creates the vault and installs the instructions for your agents. Then it walks you through what only you can do (opening the vault in Obsidian, signing in to connectors, creating scheduled tasks) one step at a time: it opens the right page, copies the text to paste, and waits for you. Stop whenever you like and pick up later with `./brain next`. Prefer chatting? Open the folder with your agent and say "set up my second brain following SETUP.md".

To try it first without installing anything, run it in Docker: see [Try it in Docker first](guide/en/README.md#try-it-in-docker-first).

## Why

Every AI session starts from scratch. You explain your projects, your team and last week's decisions again and again, while the context sits scattered across chats, mail, meeting notes and your head. Second Brain Kit gives your agents one place to look and clear rules for what to save, so the context compounds instead of evaporating.

- **Yours, in plain files.** Markdown in a folder you own, readable in Obsidian or any editor. No lock-in, no server of ours.
- **Written for agents.** Every note explains itself in a "For future agent" paragraph, with dates, sources and links.
- **Proactive.** Agents save decisions, people and work on their own, and look things up before answering.
- **Private by design.** Passwords, health, money, documents and other people's private details never go in.

## How it works

```
 Agents (Claude Code, Claude Desktop/Cowork, Codex, Cursor)
        │  read one generated instruction file
        ▼
 Core: vault + agent instructions + guided setup        your assistant's name, or none
        │  only the modules you enabled
        ▼
 Tasks  ·  Recordings  ·  Routines  ·  Google context  ·  Phone access
```

| Module | What it adds | Level |
| --- | --- | --- |
| `tasks-obsidian` | Tasks as notes in the vault, with a Bases view | Base |
| `tasks-liberamente` | Tasks in [LiberaMente](https://www.liberamente.app), on web and phone; the vault keeps the context | Intermediate |
| `meetings` | Shared rules that turn any recording into a meeting note, decisions and tasks | Intermediate |
| `recorder-google-meet` | Google Meet notes by Gemini, exported every evening | Intermediate |
| `recorder-wispr-flow` | Calls and in-person meetings recorded with Wispr Flow | Intermediate |
| `recorder-plaud` | Meetings, phone calls and voice memos from a Plaud device | Intermediate |
| `routines` | Morning briefing and evening wrap-up in the daily note | Intermediate |
| `google-context` | A twice-daily snapshot of agenda and mail for the briefings | Intermediate |
| `remote-access` | Search and write to your vault from your phone, computer off | Advanced |

Add or remove one any time:

```sh
./brain add recorder-plaud    # then offers its steps: pair the device, connect, try it
./brain remove routines
./brain next                  # the steps by hand still to do, one at a time
./brain status
```

A module is a folder with a `module.json`, an `instructions.md` that joins the agents' instructions only while the module is on, optional prompts and scripts, and a README that states what data leaves your machine. Writing a new one (another recorder, another task app) means copying a folder: see [modules/README.md](modules/README.md).

## Requirements

- Python 3.9 or newer, nothing else (plus Node.js 18+ only if you install with `npx`). On macOS, `xcode-select --install` provides it; on Windows use WSL or python.org.
- [Obsidian](https://obsidian.md) to browse the vault (optional but recommended).
- An agent that can read and write files in the vault: Claude Code, Claude Desktop or Cowork with folder access, Codex, Cursor.
- Each module lists its own needs (an account, a connector, a device).

## Updating

Run the same command on the kit folder: `npx create-second-brain second-brain-kit` (or `git pull` in a clone). Kit files are replaced; your `kit.config.json`, your vault and any module you wrote stay, and the instructions in the vault are reinstalled.

## Guide

- [English guide](guide/en/README.md): base, intermediate and advanced levels.
- [Guida in italiano](guide/it/README.md).

## Privacy and security

The kit runs on your computer and sends nothing anywhere. What your agent sends to its model provider follows that provider's terms. Each module's README has a "What leaves your machine" section. To report a vulnerability, see [SECURITY.md](SECURITY.md).

Before every commit to this repository, `python3 scripts/privacy-check.py` blocks e-mail addresses, home paths, tokens and any private term you list in `local/privacy-terms.txt` (ignored by Git).

## License

[GNU Affero General Public License v3.0](LICENSE). The third-party tools and services the modules connect to (Obsidian, LiberaMente, Wispr Flow, Plaud, Google, Cloudflare) have their own terms.
