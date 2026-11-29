# Guide

Three levels. Each one works on its own: stop wherever the second brain already pays off.

| Level | You get | You need | Time (estimate) |
| --- | --- | --- | --- |
| [Base](#base) | A vault your agents read and write on their own; tasks in the vault | Obsidian, one agent | 15 minutes |
| [Intermediate](#intermediate) | Meetings and voice memos become notes and tasks; morning and evening briefings; tasks in LiberaMente | A recorder or Google Meet, connectors, scheduled tasks | 1 hour |
| [Advanced](#advanced) | Your vault from the phone with the computer off; several agents with the same rules | GitHub and Cloudflare accounts | Half a day |

---

## Base

### 1. Install

```sh
npx create-second-brain
```

This copies the kit into `./second-brain-kit` and starts the setup (Node.js 18+ and Python 3.9+). Later commands run from that folder: `cd second-brain-kit`, then `./brain status`. Without Node:

```sh
git clone https://github.com/CristianoSticca/SecondBrainKit.git
cd SecondBrainKit
./brain setup
```

Answer the questions. For a first run: any name or none, a new folder for the vault, tasks "In the vault", no recordings, routines optional. The command creates the vault, writes `_kit/INSTRUCTIONS.md` inside it, plus `CLAUDE.md` and `AGENTS.md` pointers so agents find the instructions on their own.

### Try it in Docker first

Want to try the setup without installing anything on your computer? With [Docker Desktop](https://www.docker.com/products/docker-desktop/) open, run:

```sh
docker run -it --rm -v sbk-test:/root -w /root node:22 npx -y create-second-brain
```

The `node:22` image already has Node.js and Python. The kit and the vault (`/root/SecondBrain`) live in a Docker volume called `sbk-test`, so nothing is written on your computer. Inside the container the links are shown instead of opened, and there is no Obsidian or Claude Desktop: it is a test of the CLI and of the guided steps. Pick up again later, or try another command:

```sh
docker run -it --rm -v sbk-test:/root -w /root/second-brain-kit node:22 ./brain next
docker run -it --rm -v sbk-test:/root -w /root/second-brain-kit node:22 ./brain add tasks-liberamente
```

To see the vault in Obsidian on your computer, add `-v "$HOME/sbk-vault:/root/SecondBrain"` to the first command: the vault is then written to the `sbk-vault` folder in your home. When you are done, `docker volume rm sbk-test` deletes everything.

### 2. Do the steps only you can do

Some things the kit cannot do for you: opening the vault in Obsidian, signing in to a connector, creating a scheduled task. At the end of the setup the CLI lists them and offers to walk you through them, one at a time:

```
[4/11] Connect Plaud to your agent  Plaud recorder
  Claude: Settings > Connectors, add Plaud and sign in with your Plaud account.
  Link: https://claude.ai/settings/connectors
  › Open it now? [Y/n]:
  › Enter when done, s to skip, q to stop:
```

- **Link:** the right page opens in your browser.
- **Text to paste** (for example the prompt of a scheduled task) is shown and copied to the clipboard.
- **Say:** a sentence to try in a new agent session, to check that the step works.
- **Enter** marks the step done, **s** skips it for now, **q** stops. The kit remembers what is done (in `local/guide.json`).

Pick up where you left off with `./brain next`. `./brain next --all` shows every step again, and `./brain status` lists them with a ✓ next to the done ones. When you `./brain add` a module, the CLI offers its steps right away.

### 3. Open the vault

Open the folder in Obsidian ("Open folder as vault"). You will see `Inbox`, `wiki` (people, projects, meetings, days, concepts, logs), `Logs` and `Bases`. Two example notes show the format: delete them when you have real ones.

### 4. Connect your agent

- **Claude Code, Codex, Cursor:** start a session inside the vault folder. To have the second brain in every project, run `python3 tools/kit.py install --global` (it adds a marked block to `~/.claude/CLAUDE.md` and `~/.codex/AGENTS.md`).
- **Claude Desktop or Cowork:** give it access to the vault folder, then paste `generated/claude-account.txt` once into your personal preferences.

### 5. Use it

Talk normally. Useful phrases:

- "note that we decided to move the launch to March" saves a decision.
- "what did we decide about the launch?" retrieves it.
- "Anna Rossi is the new design lead" creates a person note.
- "what do I have to do?" lists your tasks.

At the end of meaningful work, agents tell you in one line what they saved.

---

## Intermediate

Every module below has a few steps only you can do (an account, a connector, a scheduled task). `./brain add` offers to walk you through them, and `./brain next` picks them up later.

### Tasks in LiberaMente

`./brain add tasks-liberamente`, then add the LiberaMente connector to your agent. It is a custom connector: in Claude, Settings > Connectors > Add custom connector with the address `https://www.liberamente.app/api/mcp` (the LiberaMente app shows it in Settings > AI agents, with the steps for ChatGPT and Cursor). In Claude Code: `claude mcp add --transport http liberamente https://www.liberamente.app/api/mcp`, then `/mcp` to sign in through the browser; no API key needed. Choose Full access so the agent can also complete tasks. From now on commitments from meetings and memos go to your LiberaMente Inbox, and "what do I have to do?" reads LiberaMente live.

### Meetings and voice memos

Pick the recorders you use. Each one needs the shared `meetings` module, which `./brain add` turns on for you.

- `./brain add recorder-google-meet`: install the Apps Script from the module folder in your Google account, and point the kit to the folder Google Drive for desktop syncs.
- `./brain add recorder-wispr-flow`: turn on Wispr Flow's meeting recorder and add its connector.
- `./brain add recorder-plaud`: pair your Plaud device and add its connector.

Then say "process my meetings". A meeting recorded twice (for example Wispr Flow and Google Meet) becomes one note with both sources. Transcripts are never copied: only summaries, decisions and action items.

### Daily routines

`./brain add routines` asks for the morning and evening times. Try them by hand ("morning briefing"), then create two scheduled tasks in Claude Desktop or Cowork with the text in `generated/routine-morning.txt` and `generated/routine-evening.txt`. For agenda and mail, either add Google Calendar and Gmail connectors to your agent, or `./brain add google-context` for a twice-daily snapshot that never copies mail bodies.

---

## Advanced

### Phone and web access

`./brain add remote-access`, then follow `modules/remote-access/README.md`: the vault goes to a private GitHub repository synced by the Obsidian Git plugin, and a small Worker in your Cloudflare account exposes it as a connector to the Claude app. From the phone you can search, read, capture and append; nothing can be overwritten or deleted, and private folders stay unreachable.

### Several agents, one set of rules

Every agent reads the same `_kit/INSTRUCTIONS.md`. Change modules with `./brain`, never by editing that file: `./brain status` tells you if the vault has the current build.

### Your own module

Copy the closest folder in `modules/`, edit `module.json`, `instructions.md` and the prompt, then `./brain add <your-module>`. See `modules/README.md`.

---

## Troubleshooting

| Problem | Fix |
| --- | --- |
| The agent does not seem to know the rules | Start a new session; check `./brain status`; for Claude Desktop paste `generated/claude-account.txt` |
| `Error: module 'x' requires 'meetings'` | Use `./brain add x`, which adds requirements for you |
| A recorder says its tools are missing | Add that service's connector to your agent and start a new session |
| Routines did not run | Scheduled tasks run only while the app is open and the computer awake |
| Phone search says "the vault is being indexed" | Repeat the request; the first index fills in a few calls |
