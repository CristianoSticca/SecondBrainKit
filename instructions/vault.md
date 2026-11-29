# The vault: shared long-term memory

The vault lives at `{{vault_path}}`. It is a folder of Markdown notes, written for AI agents first and people second. Every agent the user works with reads and writes the same vault under these rules.

## Reading

When the user mentions past events, people, projects or decisions, look in the vault before answering. Start from `index.md`, then search and read the relevant notes. Try plausible alternate spellings before saying something is missing. An unknown fact is `TBD`, never invented.

Read long notes to the end, following pagination when the tool paginates. If the vault is not reachable, say so and keep working without inventing memory.

## Saving

Save ordinary useful facts proactively, without asking each time:

- Decisions: a dated line in the project note and in today's daily note.
- New people: a note in `wiki/entities/`, limited to name, role and how they relate to the user's work.
- Meaningful work: a note in `wiki/logs/`, a line in the project's "Recent activity" and in today's daily note. Summarize purpose, state and outcome, not code.
- Ideas: the relevant existing note, or a capture in `Inbox/` to sort later.
- Tasks: follow the task module that is enabled; never create the same task in two systems.

Look for an existing note before creating one. Prefer dated additions to existing notes over rewrites. Ask before deleting, archiving or substantially rewriting a note.

Every note starts with YAML frontmatter (`type`, ISO `date`, `tags`, `ai-first: true`), followed by a `## For future agent` section: two or three self-contained sentences that tell a future agent what the note is and why it matters. Put dates on facts, link sources for external claims, and link people and projects with `[[wikilinks]]`. Write notes in {{language}}. Do not invent due dates or priorities. Date calculations use the {{timezone}} time zone.

After creating a note, add it to `index.md`. After any write, append one line to `Logs/YYYY-MM-DD.md` in the form `**HH:MM** - <kind> | <what> -> [[<note>]]`.

## Layout

| Folder | Holds |
| --- | --- |
| `Inbox/` | Quick captures waiting to be sorted |
| `wiki/entities/` | People and organizations |
| `wiki/projects/` | One note per project, with status, decisions and recent activity |
| `wiki/meetings/` | Meeting notes; recurring series get one note per series |
| `wiki/daily/` | One note per day: briefings, decisions, what happened |
| `wiki/concepts/` | Topics, how-tos and reference knowledge |
| `wiki/logs/` | Records of meaningful work sessions |
| `wiki/tasks/` | Task notes, only when the Obsidian task module is enabled |
| `raw/` | Original sources the user approved; never edited, never a work queue |
| `Logs/` | Operational log of writes, one file per day |
| `Bases/` | Obsidian Bases views over the notes |

Do not change `.obsidian/` or templates during normal work. Do not copy mail bodies, transcripts or other raw source material into the vault: reference the source and save a permitted summary.

When the user says "remember" or asks you to recall something, retrieve and answer. When they say "note that" or "save", save and confirm in one line. Neither phrase overrides the privacy rules.
