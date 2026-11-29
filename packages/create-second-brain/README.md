# create-second-brain

Set up [Second Brain Kit](https://github.com/CristianoSticca/SecondBrainKit) in one command: a memory your AI agents (Claude, Codex, Cursor) read and keep up to date, in plain Markdown files you own.

```sh
npx create-second-brain            # into ./second-brain-kit
npx create-second-brain my-brain   # or a folder of your choice
```

It copies the kit into the folder and starts the guided setup: a name for your assistant (or none), where the vault goes, and which modules you want (tasks in the vault or in LiberaMente, Wispr Flow, Plaud, Google Meet, daily routines, phone access).

- **Needs** Node.js 18+ for `npx` and Python 3.9+ for the kit itself. On a Mac, `xcode-select --install` provides Python.
- **Update** by running the same command on the same folder: kit files are replaced, your `kit.config.json`, vault and own modules stay.
- **Options:** `--no-setup` only copies the files; `--version`; `--help`.
- **Privacy:** nothing is sent anywhere. The package contains the kit itself and downloads nothing else.

After the questions it walks you through the steps only you can do (connectors, scheduled tasks), one at a time. Later, from the kit folder: `./brain next` (steps still to do), `./brain add <module>`, `./brain remove <module>`, `./brain status`.

License: AGPL-3.0-only.
