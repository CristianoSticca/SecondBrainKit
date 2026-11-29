# Daily routines

Two short routines that give the second brain a rhythm:

- **Morning briefing:** processes the meetings recorded since yesterday, reads agenda, mail and tasks, and writes today's agenda and three proposed priorities in the daily note.
- **Evening wrap-up:** what got done, how the morning priorities went, what moves to tomorrow.

## Setup

1. Enable `routines` and set `settings.morning_time` and `settings.evening_time` in `kit.config.json`. Or simply run `./brain add routines`, which asks for both times and installs.
2. Try them by hand: ask your agent for the "morning briefing".
3. Schedule them. In Claude Desktop or Cowork, create two scheduled tasks; paste the text of `generated/routine-morning.txt` and `generated/routine-evening.txt` (created by `kit.py build`) as their prompts. Scheduled tasks run only while the app is open and the computer is awake.

## What leaves your machine

Nothing new. The routines read your vault, your other modules and your agent's connectors.

## Turn it off

Delete the scheduled tasks, remove the module and rebuild.
