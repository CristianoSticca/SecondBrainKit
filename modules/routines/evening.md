Evening wrap-up.

Vault: `{{vault_path}}`. Read the vault's agent instructions before writing. Today's date: compute it in {{timezone}}.

## 1. Read the sources (read, do not copy)
1. `wiki/daily/<today>.md`: the morning priorities and what was saved during the day.
2. **Tasks** from the enabled task module: completed today, due today or overdue.
3. `Logs/<today>.md`: notes created or updated today.
4. **Tomorrow's agenda:** evening context snapshot if `google-context` is enabled, otherwise the calendar connector.

## 2. Write
Add a `## Evening wrap-up` section to `wiki/daily/<today>.md`, with:
- **Done today:** tasks closed, meetings held, decisions saved.
- **Morning priorities:** ✅ done, 🔄 in progress or ❌ not touched, one line each.
- **Still open:** what moves to tomorrow and why, if it is clear.
- **Tomorrow:** agenda, with ⚠️ on what needs preparing.

At most 25 lines, nothing sensitive. If a task is clearly done but still open, propose closing it with its title and ID, without doing it. Append the log line `**HH:MM** - briefing | evening -> [[wiki/daily/<today>]]` and reply with a 5-8 line summary.
