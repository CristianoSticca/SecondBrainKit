# Tasks: Obsidian

Tasks live in the vault, one note per task in `wiki/tasks/`, listed by `Bases/Tasks.base`.

- Before creating a task, search `wiki/tasks/` for an existing one. A similar title is not proof of identity: compare project and context.
- A task note has frontmatter `type: task`, `date` (capture date), `status` (`todo`, `doing`, `waiting`, `done`, `cancelled`), optional `due`, optional `priority` (`high`, `medium`, `low`), optional `project` (a wikilink), `tags`, `ai-first: true`, then `## For future agent` and a short description with the origin (meeting, conversation, memo).
- File name: `wiki/tasks/<short title>.md`.
- Never infer a due date from the capture date, and never set a priority the user did not state.
- To complete a task, set `status: done` and add a dated line saying how it was closed. Do not delete task notes.
- Capture only real commitments of the user. Suggestions and internal implementation steps are not tasks.
- "What do I have to do?" reads open tasks from `wiki/tasks/`: overdue first, then due soon, then the rest by priority.
