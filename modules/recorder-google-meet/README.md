# Google Meet recorder

If your Google Workspace has "Take notes with Gemini" in Meet, each meeting leaves a Google Doc with a summary, decisions and next steps. A small Apps Script copies those docs every evening into a Drive folder as Markdown; Google Drive for desktop syncs them to your computer, and your agent turns them into meeting notes.

## Setup

1. Open [script.google.com](https://script.google.com) with the account you use for Meet, create a project and paste `ExportMeetNotes.gs`.
2. If your Meet runs in another language, add its title markers to `TITLE_MARKERS`.
3. Run `setup` and authorize. It creates `SecondBrain-Export` in your Drive, exports the last month and schedules a daily run.
4. Make sure Google Drive for desktop syncs that folder, and put its local path in `kit.config.json` under `settings.google_meet_export_dir`.
5. Enable `meetings` and `recorder-google-meet`, then run `python3 tools/kit.py build --install`.

Some organizations block Apps Script or Drive for desktop. If so, a Google Drive connector in your agent can read the same folder.

## What leaves your machine

Nothing new: the notes already live in your Google Drive, and the script copies them inside the same account.

## Turn it off

Delete the trigger in the Apps Script project, remove the module and rebuild.
