# Tasks in Obsidian

The simplest task setup: no account, no connector. Each task is a note in `wiki/tasks/`, and `Bases/Tasks.base` shows the open, done and overdue ones.

**Use it when** you want everything in one place, or you are just starting.
**Switch to** `tasks-liberamente` when you want a task app on your phone with inbox, contexts and reminders.

## Setup

Nothing to install. Enable it in `kit.config.json` and run `python3 tools/kit.py build --install`.

## What leaves your machine

Nothing beyond what your agent already sends to its model provider.

## Turn it off

Remove `tasks-obsidian` from `modules` and rebuild. Existing task notes stay where they are.
