# Meeting notes

The shared rules that turn meetings into notes: where to write, the note template, links to people and projects, which action items become tasks, and what never enters the vault. It does nothing alone: enable at least one recorder.

| Recorder | Captures | Needs |
| --- | --- | --- |
| `recorder-google-meet` | Google Meet calls with Gemini notes | Google Workspace with Gemini notes, Google Drive for desktop |
| `recorder-wispr-flow` | Any call or in-person meeting recorded on your computer | Wispr Flow with its MCP connector |
| `recorder-plaud` | In-person meetings, phone calls and voice memos from a Plaud device | A Plaud recorder with its MCP connector |

Adding a recorder means adding a folder with the same shape: `module.json` with `"requires": ["meetings"]`, `instructions.md`, a prompt that finds and reads recordings, and a README. The writing rules stay here.

## Run it

Ask your agent: "process my meetings". With the `routines` module, the morning routine does it for you.
