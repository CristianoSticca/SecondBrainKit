# Tasks: LiberaMente

LiberaMente is the source of truth for tasks. The vault is context: it can mention a task and its ID, but it never keeps a second copy to maintain.

## Capture

- Before creating a task, search LiberaMente (and the relevant vault notes) for an existing item. Match stable IDs first; a similar title alone does not prove identity.
- Capture new commitments in the LiberaMente Inbox with the connector, writing `Origin: {{assistant}}` and the useful context in the notes. Keep the returned type and ID; never invent IDs or links.
- Capture only real commitments of the user, not every suggestion or implementation step.
- Never infer a due date from the capture date. Priority is explicit or absent.

## Priority markers

Keep the colored convention in the task title: 🔴 critical, 🟡 important, 🟢 low. Add exactly one marker only when the priority is explicit in the request or in the source. When an explicit priority changes, replace the marker instead of adding another. Never bulk relabel existing tasks.

## Updates

For an existing task, update or complete that item instead of creating a new one. When an Inbox item becomes an action and its ID changes, keep the provenance in its notes.

"What do I have to do?" reads LiberaMente live: today, overdue, due soon, waiting, Inbox.

## When LiberaMente is not reachable

Do not claim success and do not create a permanent duplicate in the vault. Keep the proposed task in the conversation, or in a `## Tasks to capture` section of the note you are writing, so the next session can capture it. Say what is pending.
