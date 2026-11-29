# Meetings

Meeting recordings and exports are turned into notes by the enabled recorder modules. All of them follow `{{prompts}}/meetings/meeting-notes.md`. Read it before processing any meeting.

- When the user asks to process meetings, run each enabled recorder's prompt in turn, then report what each source produced.
- A meeting recorded by more than one source becomes one note, with every source listed.
- A recording is marked processed only after its notes are written successfully. If something fails, leave it pending for the next run.
- Never copy a transcript into the vault. Save summaries, decisions and action items only.
