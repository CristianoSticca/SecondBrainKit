# Remote connector

A Cloudflare Worker (TypeScript) that exposes your vault, stored in a private GitHub repository, as a remote MCP connector (Streamable HTTP on `/mcp`) for Claude and other MCP clients. Access is protected by OAuth 2.1 with GitHub sign-in, and only one account is allowed (login and numeric id must both match). The MCP server is stateless: no Durable Objects.

This file contains only variable names and placeholders. No real value belongs here or in Git.

## 0. Costs and Cloudflare plan

The search index is incremental: after the first fill, only new or changed notes are read again from GitHub. Each invocation reads at most 35 notes (`FETCH_BUDGET` in `src/search.ts`) to stay below the 50 subrequests of the Free plan.

- **First fill:** about 7 requests for 250 notes. Until the index is complete, search answers "the vault is being indexed, try again shortly", never partial results.
- **CPU limit (not verified):** the Free plan allows 10 ms of CPU per request. A large vault may exceed it. If `wrangler tail` shows CPU errors, you need Workers Paid (check current prices on Cloudflare).
- **GitHub quota:** 5,000 calls per hour per token; a rebuild normally uses a few dozen.

## 1. Requirements and install

Node.js LTS, a Cloudflare account, and the GitHub account that owns the vault repository. From this folder:

    npm ci
    npx wrangler login
    cp wrangler.example.toml wrangler.toml

`npm ci` reads `.npmrc` (`legacy-peer-deps=true`). Run it before any `npx wrangler`, otherwise `npx` downloads another wrangler version.

## 2. KV namespaces and Worker URL

    npx wrangler kv namespace create VAULT_CACHE
    npx wrangler kv namespace create OAUTH_KV

Put the two printed ids in your local `wrangler.toml`. Your Worker URL will be `https://second-brain-remote.<your-subdomain>.workers.dev` (the subdomain is in the Cloudflare dashboard, Workers & Pages), with no trailing `/`.

## 3. GitHub OAuth app and repository token

**OAuth App (sign-in).** GitHub, Settings, Developer settings, OAuth Apps, New OAuth App. Homepage URL: `<worker-url>`. Authorization callback URL: `<worker-url>/callback`. Generate a client secret. No scope is requested: only your identity is read, and the user token is discarded right away.

**Fine-grained token (vault access).** GitHub, Settings, Developer settings, Fine-grained tokens. Repository access: only the vault repository. Permissions: Contents, read and write. Nothing else. Set an expiry and renew it.

## 4. Secrets and variables

    npx wrangler secret put GITHUB_TOKEN               # the fine-grained token
    npx wrangler secret put GITHUB_OAUTH_CLIENT_ID
    npx wrangler secret put GITHUB_OAUTH_CLIENT_SECRET
    npx wrangler secret put COOKIE_ENCRYPTION_KEY      # for example: openssl rand -hex 32
    npx wrangler secret put ALLOWED_GITHUB_LOGIN       # the only GitHub login allowed
    npx wrangler secret put PUBLIC_BASE_URL            # <worker-url>

Variables in `wrangler.toml` under `[vars]`:

| Name | Value |
| --- | --- |
| `GITHUB_REPO` | vault repository, `owner/name` |
| `GITHUB_BRANCH` | vault branch, usually `main` |
| `RESERVED_SEGMENTS` | folder names never reachable remotely |
| `INSTRUCTIONS_PATH` | the agent instructions note, `_kit/INSTRUCTIONS.md` |
| `ALLOWED_GITHUB_ID` | numeric id of the allowed account, from `https://api.github.com/users/<login>` |

If any value is missing, or `ALLOWED_GITHUB_ID` is not numeric, the Worker answers 500 to every request.

## 5. Reserved folders

`RESERVED_SEGMENTS` matches exact folder names, ignoring case and accents: a folder called `Personal journal` is not reserved by `journal`. Check the real names of your private folders before deploying. `.obsidian` and `.git` are always reserved.

## 6. Rate limit (recommended)

Client registration is open, as MCP clients require. The Worker already caps the registration body at 16 KiB and expires registered clients after 7 days. In the Cloudflare dashboard (Security, WAF, Rate limiting rules; the Free plan includes one), add a rule on `/oauth/register` and `/authorize`, for example a few dozen requests per minute per IP, action Block.

## 7. Deploy and check

    npx wrangler deploy

1. `GET <worker-url>/` answers 200 only when the configuration is complete.
2. In Claude: Settings, Connectors, add a custom connector with URL `<worker-url>/mcp`. You see a consent page, then GitHub sign-in; any other account gets 403.
3. In a chat, ask for a vault search and for a note.
4. Live logs: `npx wrangler tail`. Logs hold only event names and status codes.

## 8. How to switch it off (fastest first)

1. Revoke the fine-grained token: vault access stops at once.
2. Set `ALLOWED_GITHUB_LOGIN` to a login that does not exist: every session is refused.
3. `npx wrangler delete` removes the Worker.

Deleting the GitHub OAuth app does not close existing sessions: the Worker issues its own tokens, and refresh tokens last 30 days.

## What it does not do

Remote clients can search, read, create new notes under `wiki/` or `Inbox/` and append dated blocks to existing notes. Nothing is overwritten, moved or deleted. Meeting processing and routines wait for your computer.

## Development

    npm ci
    npm test
    npm run typecheck

Some code comments are still in Italian, from the project this connector comes from.
