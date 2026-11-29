# Google context snapshot

Your agent works better when it knows what is on your calendar and in your inbox, but you may not want to give it live access to everything. This module writes a short snapshot twice a day (agenda for today and tomorrow, mail worth a look, documents you changed) into a Drive folder, one file per account. The routines read it; nothing is copied into the vault.

**Alternative:** if your agent has Google Calendar and Gmail connectors, the routines can use them directly and you can skip this module.

## Setup

1. Open [script.google.com](https://script.google.com) with each account (for example work and personal), create a project and paste `ContextSnapshot.gs`.
2. Set `ACCOUNT_LABEL` (`work`, `personal`). Leave `INCLUDE_SNIPPETS` false unless you want a short excerpt of each mail.
3. Run `setup` and authorize: it schedules snapshots at 07:00 and 17:00.
4. Put the local path of the synced `SecondBrain-Context` folder in `kit.config.json` under `settings.google_context_dir`, enable the module and rebuild.

## What leaves your machine

Nothing new. Snapshots live in your own Drive and on your computer for 14 days, then go to the trash.

## Turn it off

Delete the triggers in each Apps Script project, remove the module and rebuild.
