# Wispr Flow recorder

[Wispr Flow](https://wisprflow.ai) records the meetings you choose on your computer, online or in person, and produces notes and a transcript. This module reads them through the Wispr Flow MCP connector and writes meeting notes with the shared `meetings` rules.

## Setup

1. Install Wispr Flow and turn on its meeting recorder.
2. Add the Wispr Flow connector to your agent.
3. Enable `meetings` and `recorder-wispr-flow` in `kit.config.json`, then run `python3 tools/kit.py build --install`.
4. Ask your agent: "process my Wispr Flow meetings".

## What leaves your machine

Recordings and transcripts are stored by Wispr Flow under its own terms. The agent reads them through the connector and saves only summaries in your vault.

## Turn it off

Remove the module and rebuild. `state/wispr-processed.txt` can be deleted.
