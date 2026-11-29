# Plaud recorder

[Plaud](https://www.plaud.ai) devices record in-person meetings, phone calls and voice memos, and produce a summary and a transcript. This module reads them through the Plaud MCP connector: meetings become meeting notes, voice memos become captures and tasks.

## Setup

1. Pair your Plaud device with its app and let recordings sync.
2. Add the Plaud connector to your agent.
3. Enable `meetings` and `recorder-plaud` in `kit.config.json`, then run `python3 tools/kit.py build --install`.
4. Record a short test memo, then ask your agent: "process my Plaud recordings".

## What leaves your machine

Recordings and transcripts are stored by Plaud under its own terms. Signed links to audio are never written to the vault.

## Turn it off

Remove the module and rebuild. `state/plaud-processed.txt` can be deleted.
