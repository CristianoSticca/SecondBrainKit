Morning briefing.

Vault: `{{vault_path}}`. Read the vault's agent instructions before writing. Today's date: compute it in {{timezone}}.

## 1. Process what arrived overnight
If the `meetings` module is enabled, process new meetings and recordings first, following the meetings instructions. Report each source in one line.

## 2. Read the sources (read, do not copy)
1. **Agenda and mail:** today's context snapshot if the `google-context` module is enabled, otherwise the calendar and mail connectors of your agent. If neither is available, say so in one line.
2. **Tasks:** from the enabled task module: due today, overdue, due soon, waiting on others, inbox.
3. **Meetings of yesterday** in `wiki/meetings/`: the user's action items. If a recent note has a `## Tasks to capture` section and those tasks do not exist yet, capture them now.
4. **Yesterday's daily note**, section "Evening wrap-up": what stayed open.

## 3. Write
Add a `## Morning briefing` section to `wiki/daily/<today>.md` (create it if missing, `type: daily`, preamble), with:
- **Today's agenda** in time order. Mark with ⚠️ invitations to confirm and overlaps.
- **Three priorities for today** that you propose, each with half a line of why.
- **To do:** tasks due or overdue, and action items from yesterday's meetings.
- **Mail worth a look:** at most 5, sender, subject and why it matters. Never the body.
- **Waiting on others:** what to unblock or follow up.

At most 30 lines, wikilinks to people and projects, nothing sensitive. Do not change existing tasks: only propose. Append the log line `**HH:MM** - briefing | morning -> [[wiki/daily/<today>]]` and reply with a 5-8 line summary that reads well as a notification.
