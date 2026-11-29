# Phone and web access

Your second brain lives on your computer. This module lets you reach it from the Claude app on your phone or the web, even when the computer is off: search, read, capture new notes and append to existing ones.

```
Phone (Claude)  ->  Connector (your Cloudflare Worker)  ->  GitHub (your private vault repo)  <-  Obsidian Git  <->  Vault on your computer
```

It is the most technical module: you deploy a small Worker in your own Cloudflare account. Nothing goes through a third-party service of ours.

## Setup

1. Put the vault in a private GitHub repository and install the Obsidian Git community plugin with automatic sync (every 5 minutes is a good start).
2. Add this `.gitattributes` line to the vault so the index and logs merge on their own: `index.md merge=union` and `Logs/*.md merge=union`.
3. Deploy the connector following [connector/README.md](connector/README.md).
4. Enable `remote-access` and rebuild, so local agents know the remote rules too.

## What leaves your machine

The vault is read from your private GitHub repository by a Worker in your own Cloudflare account, and a search index is cached in your Cloudflare KV. Reserved folders are never read.

## Turn it off

See "How to switch it off" in the connector README.
