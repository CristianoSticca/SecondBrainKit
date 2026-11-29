# Security

## Reporting a vulnerability

Please do not open a public issue. Use GitHub's private vulnerability reporting on this repository (Security, Report a vulnerability). You will get an answer within 7 days.

## Supported versions

Only the latest commit on `main` is supported. The remote connector (`modules/remote-access/connector`) runs in your own Cloudflare account: update it with `npm ci` and `npx wrangler deploy` when a fix is released.

## What the kit does and does not do

- The kit writes files on your computer only. It makes no network requests.
- It never stores credentials. Module settings hold folder paths and times, nothing secret.
- The remote connector, if you deploy it, keeps its secrets in Cloudflare (`wrangler secret put`), allows exactly one GitHub account and can only create notes or append to them.
