# Tasks in LiberaMente

[LiberaMente](https://www.liberamente.app) is a task app built on the Getting Things Done method: Inbox, next actions, waiting, someday, contexts and projects, on web and phone. With this module your agent captures commitments from meetings, voice memos and conversations straight into your LiberaMente Inbox, and reads your tasks live when you ask what to do.

**Use it when** you want tasks on your phone, with a real inbox and review flow, while the vault keeps the context.
**Alternative:** `tasks-obsidian`, with no account.

## Setup

1. Create a LiberaMente account.
2. Add the LiberaMente connector to your agent. It is a custom MCP connector at `https://www.liberamente.app/api/mcp`; the LiberaMente app shows the address and the steps for each client in Settings > AI agents.
   - Claude (app, Desktop, Cowork): Settings > Connectors > Add custom connector, paste the address, sign in to LiberaMente.
   - Claude Code: run `claude mcp add --transport http liberamente https://www.liberamente.app/api/mcp`, then type `/mcp` in a session and sign in to LiberaMente in the browser. No API key is needed. Optional alternative without a browser: create an API key in LiberaMente (Settings > AI agents > Create API key) and add `--header "Authorization: Bearer <key>"` to the same command.
   - ChatGPT, Cursor and other MCP clients: follow the instructions on the same LiberaMente page.
   - Access level: **Full access** lets the agent update and complete tasks (moving to the trash, never deleting for good). **Read and add** is enough for capture only; **Read only** cannot capture.
3. Enable `tasks-liberamente` in `kit.config.json` and run `python3 tools/kit.py build --install`.
4. Test it: ask your agent "capture a test task in my inbox", then delete the test task in the app.

## What leaves your machine

Task titles, notes and status are stored in your LiberaMente account. The vault itself is not sent to LiberaMente.

## Turn it off

Remove the module and rebuild. Your tasks stay in LiberaMente.
