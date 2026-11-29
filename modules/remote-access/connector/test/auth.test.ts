import { describe, expect, it } from "vitest";
import { createExecutionContext, env as bindings, waitOnExecutionContext } from "cloudflare:test";
import { exports as workerExports } from "cloudflare:workers";
import { isAllowedLogin } from "../src/auth";
import { CLIENT_REGISTRATION_TTL_SECONDS, MAX_REGISTRATION_BODY_BYTES, callTool, createWorker, SERVER_INSTRUCTIONS, TOOL_NAMES, toolErrorMessage } from "../src/index";
import type { Config, Env } from "../src/config";
import { HttpError, RateLimitError, ConflictError } from "../src/github";
import { ReservedPathError } from "../src/policy";
import { WritePathError } from "../src/tools/write";

const BASE = "https://vault.example.com";
const REPO_TOKEN = "github_pat_REPO_TOKEN_must_never_leak_0123456789";
const USER_TOKEN = "gho_USER_TOKEN_must_never_leak_9876543210";
const CLIENT_REDIRECT = "https://client.example/cb";

const cfg: Config = {
  repo: "owner/vault",
  branch: "main",
  allowedLogin: "Fixture-Owner",
  allowedId: "4242",
  reservedSegments: ["salute"],
  instructionsPath: "_kit/INSTRUCTIONS.md",
};

function makeEnv(overrides: Partial<Record<keyof Env, unknown>> = {}): Env {
  const b = bindings as unknown as Record<string, unknown>;
  return {
    GITHUB_REPO: "owner/vault",
    GITHUB_BRANCH: "main",
    RESERVED_SEGMENTS: "salute",
    INSTRUCTIONS_PATH: "_kit/INSTRUCTIONS.md",
    ALLOWED_GITHUB_LOGIN: "Fixture-Owner",
    ALLOWED_GITHUB_ID: "4242",
    GITHUB_TOKEN: REPO_TOKEN,
    GITHUB_OAUTH_CLIENT_ID: "oauth-client-id",
    GITHUB_OAUTH_CLIENT_SECRET: "oauth-client-secret",
    COOKIE_ENCRYPTION_KEY: "k".repeat(48),
    PUBLIC_BASE_URL: BASE,
    VAULT_CACHE: b.VAULT_CACHE,
    OAUTH_KV: b.OAUTH_KV,
    ...overrides,
  } as unknown as Env;
}

// ---- Fake GitHub (OAuth + API) ----

const VAULT: Record<string, string> = {
  "index.md": "# Index\n\n- [[wiki/concepts/Idea]] - idea\n",
  "wiki/concepts/Idea.md": "---\ntype: concept\n---\n# Idea\nUna nota di prova.\n",
  "_kit/INSTRUCTIONS.md": "# Istruzioni\nSegui le regole.\n",
};

type FakeOpts = { userLogin?: string; userId?: number; failRepo?: boolean };
type Call = { url: string; method: string; auth: string | null; body: string };

function fakeGitHub(opts: FakeOpts = {}) {
  const calls: Call[] = [];
  const b64 = (s: string) => btoa(String.fromCharCode(...new TextEncoder().encode(s)));
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    const url = new URL(req.url);
    const body = req.method === "GET" ? "" : await req.text();
    calls.push({ url: req.url, method: req.method, auth: req.headers.get("authorization"), body });
    const json = (data: unknown, status = 200) =>
      new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });

    if (url.host === "github.com" && url.pathname === "/login/oauth/access_token") {
      return json({ access_token: USER_TOKEN, token_type: "bearer", scope: "" });
    }
    if (url.host === "api.github.com" && url.pathname === "/user") {
      return json({ login: opts.userLogin ?? "Fixture-Owner", id: opts.userId ?? 4242, name: "Somebody" });
    }
    if (url.host === "api.github.com" && url.pathname.startsWith("/repos/owner/vault/")) {
      if (opts.failRepo) {
        // A hostile/buggy upstream echoing the credential in its error message
        return json({ message: `Bad credentials for ${req.headers.get("authorization")}` }, 500);
      }
      const p = url.pathname.slice("/repos/owner/vault".length);
      if (p === "/git/ref/heads/main") return json({ object: { sha: "c1" } });
      if (p === "/git/commits/c1") return json({ tree: { sha: "t1" } });
      if (p === "/git/trees/t1") {
        return json({ tree: Object.keys(VAULT).map((path) => ({ path, type: "blob", sha: `s-${path}`, size: 10 })) });
      }
      if (p.startsWith("/contents/")) {
        const path = decodeURIComponent(p.slice("/contents/".length));
        if (!(path in VAULT)) return json({ message: "Not Found" }, 404);
        return json({ type: "file", path, sha: `s-${path}`, encoding: "base64", content: b64(VAULT[path]) });
      }
    }
    return json({ message: "unexpected" }, 599);
  }) as typeof fetch;
  return { fetch: fetchFn, calls };
}

// ---- Helpers for the OAuth flow ----

class Jar {
  private cookies = new Map<string, string>();
  take(res: Response) {
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(";");
      const i = pair.indexOf("=");
      this.cookies.set(pair.slice(0, i).trim(), pair.slice(i + 1).trim());
    }
  }
  header() {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
  }
}

async function call(worker: ExportedHandler<Env>, env: Env, req: Request): Promise<Response> {
  const ctx = createExecutionContext();
  const res = await worker.fetch!(req as Request<unknown, IncomingRequestCfProperties>, env, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

function b64url(bytes: ArrayBuffer): string {
  return btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function startLogin(worker: ExportedHandler<Env>, env: Env) {
  const reg = await call(
    worker,
    env,
    new Request(`${BASE}/oauth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_name: "Test client",
        redirect_uris: [CLIENT_REDIRECT],
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
      }),
    }),
  );
  expect(reg.status).toBe(201);
  const { client_id } = (await reg.json()) as { client_id: string };

  const verifier = crypto.randomUUID() + crypto.randomUUID();
  const challenge = b64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  const q = new URLSearchParams({
    response_type: "code",
    client_id,
    redirect_uri: CLIENT_REDIRECT,
    state: "client-state",
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource: `${BASE}/mcp`,
  });
  const jar = new Jar();
  const page = await call(worker, env, new Request(`${BASE}/authorize?${q}`));
  expect(page.status).toBe(200);
  jar.take(page);
  const html = await page.text();
  const handle = /name="handle" value="([^"]+)"/.exec(html)?.[1];
  expect(handle).toBeTruthy();

  const approve = await call(
    worker,
    env,
    new Request(`${BASE}/authorize?${q}`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", cookie: jar.header() },
      body: new URLSearchParams({ handle: handle!, decision: "approve" }),
    }),
  );
  expect(approve.status).toBe(302);
  jar.take(approve);
  const gh = new URL(approve.headers.get("location")!);
  expect(gh.origin + gh.pathname).toBe("https://github.com/login/oauth/authorize");
  expect(gh.searchParams.get("client_id")).toBe("oauth-client-id");
  expect(gh.searchParams.get("redirect_uri")).toBe(`${BASE}/callback`);
  expect(gh.searchParams.get("code_challenge_method")).toBe("S256");
  const state = gh.searchParams.get("state")!;

  const callback = await call(
    worker,
    env,
    new Request(`${BASE}/callback?code=github-code&state=${encodeURIComponent(state)}`, {
      headers: { cookie: jar.header() },
    }),
  );
  return { callback, client_id, verifier };
}

async function login(worker: ExportedHandler<Env>, env: Env): Promise<string> {
  const { callback, client_id, verifier } = await startLogin(worker, env);
  expect(callback.status).toBe(302);
  const back = new URL(callback.headers.get("location")!);
  expect(back.origin + back.pathname).toBe(CLIENT_REDIRECT);
  expect(back.searchParams.get("state")).toBe("client-state");
  const tok = await call(
    worker,
    env,
    new Request(`${BASE}/oauth/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: back.searchParams.get("code")!,
        redirect_uri: CLIENT_REDIRECT,
        client_id,
        code_verifier: verifier,
      }),
    }),
  );
  expect(tok.status).toBe(200);
  const { access_token } = (await tok.json()) as { access_token: string };
  return access_token;
}

let rpcId = 0;
async function mcp(worker: ExportedHandler<Env>, env: Env, token: string | null, method: string, params: unknown = {}) {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    "mcp-protocol-version": "2025-06-18",
    host: new URL(BASE).host,
  };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await call(
    worker,
    env,
    new Request(`${BASE}/mcp`, {
      method: "POST",
      headers,
      body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }),
    }),
  );
  const text = await res.text();
  let body: any = null;
  if (res.ok) {
    const data = text.includes("data:")
      ? text
          .split("\n")
          .filter((l) => l.startsWith("data:"))
          .map((l) => l.slice(5).trim())
          .pop()!
      : text;
    body = JSON.parse(data);
  }
  return { res, text, body };
}

async function initialize(worker: ExportedHandler<Env>, env: Env, token: string) {
  return mcp(worker, env, token, "initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "test", version: "1" },
  });
}

async function grantKeys(prefix: string): Promise<string[]> {
  const kv = (bindings as unknown as { OAUTH_KV: KVNamespace }).OAUTH_KV;
  return (await kv.list({ prefix })).keys.map((k) => k.name);
}

// ---- Tests ----

describe("isAllowedLogin", () => {
  it("accepts only the configured GitHub login, case-insensitive", () => {
    expect(isAllowedLogin("Fixture-Owner", cfg)).toBe(true);
    expect(isAllowedLogin("fixture-owner", cfg)).toBe(true);
    expect(isAllowedLogin("FIXTURE-OWNER", cfg)).toBe(true);
    expect(isAllowedLogin("someone-else", cfg)).toBe(false);
    expect(isAllowedLogin("Fixture-Owner2", cfg)).toBe(false);
    expect(isAllowedLogin("Fixture", cfg)).toBe(false);
  });

  it("trims surrounding whitespace on both sides", () => {
    expect(isAllowedLogin("  fixture-owner\n", cfg)).toBe(true);
    expect(isAllowedLogin("fixture-owner", { ...cfg, allowedLogin: "  Fixture-Owner  " })).toBe(true);
  });

  it("rejects empty logins and an empty configuration", () => {
    expect(isAllowedLogin("", cfg)).toBe(false);
    expect(isAllowedLogin("   ", cfg)).toBe(false);
    expect(isAllowedLogin("", { ...cfg, allowedLogin: "" })).toBe(false);
    expect(isAllowedLogin("  ", { ...cfg, allowedLogin: " " })).toBe(false);
    expect(isAllowedLogin(undefined as unknown as string, cfg)).toBe(false);
  });

  it("rejects unicode lookalikes", () => {
    expect(isAllowedLogin("fixture-оwner", cfg)).toBe(false); // Cyrillic o
    expect(isAllowedLogin("fixture-ówner", cfg)).toBe(false);
    expect(isAllowedLogin("fixture‐owner", cfg)).toBe(false); // unicode hyphen
    expect(isAllowedLogin("fixture-owner​", cfg)).toBe(false); // zero-width space
    // KELVIN SIGN lowercases to ASCII "k": must not match
    expect(isAllowedLogin("Kevin", { ...cfg, allowedLogin: "kevin" })).toBe(false);
    expect(isAllowedLogin("ﬁona", { ...cfg, allowedLogin: "fiona" })).toBe(false);
  });
});

describe("GitHub login", () => {
  it("completes authorization for the allowed login and keeps no GitHub user token", async () => {
    const gh = fakeGitHub({ userLogin: "fixture-OWNER", userId: 1001 });
    const worker = createWorker({ fetch: gh.fetch });
    const token = await login(worker, makeEnv({ ALLOWED_GITHUB_ID: "1001" }));
    expect(token).toBeTruthy();

    const exchange = gh.calls.find((c) => c.url === "https://github.com/login/oauth/access_token")!;
    const form = new URLSearchParams(exchange.body);
    expect(form.get("client_id")).toBe("oauth-client-id");
    expect(form.get("code")).toBe("github-code");
    expect(form.get("code_verifier")).toBeTruthy();
    const userCalls = gh.calls.filter((c) => c.url === "https://api.github.com/user");
    expect(userCalls).toHaveLength(1);
    expect(userCalls[0].auth).toBe(`Bearer ${USER_TOKEN}`);
    // the repo token is never used for the user lookup
    expect(gh.calls.some((c) => c.auth?.includes(REPO_TOKEN) && !c.url.includes("/repos/"))).toBe(false);
    expect(await grantKeys("grant:github-1001:")).toHaveLength(1);
  });

  it("returns 403 for a non-allowed login without completing authorization or echoing it", async () => {
    const gh = fakeGitHub({ userLogin: "mallory-the-intruder", userId: 666 });
    const worker = createWorker({ fetch: gh.fetch });
    const { callback } = await startLogin(worker, makeEnv());
    expect(callback.status).toBe(403);
    expect(callback.headers.get("location")).toBeNull();
    const text = await callback.text();
    expect(text).not.toContain("mallory");
    expect(text).not.toContain(USER_TOKEN);
    expect(text).not.toContain(REPO_TOKEN);
    expect(await grantKeys("grant:github-666:")).toHaveLength(0);
  });

  it("rejects a callback without the browser-bound state", async () => {
    const worker = createWorker({ fetch: fakeGitHub().fetch });
    const res = await call(worker, makeEnv(), new Request(`${BASE}/callback?code=x&state=forged`));
    expect(res.status).toBe(400);
    expect(res.headers.get("location")).toBeNull();
  });
});

describe("MCP endpoint", () => {
  it("rejects every tool call without a valid session", async () => {
    const gh = fakeGitHub();
    const worker = createWorker({ fetch: gh.fetch });
    const env = makeEnv();
    const none = await mcp(worker, env, null, "tools/call", { name: "read_index", arguments: {} });
    expect(none.res.status).toBe(401);
    expect(none.res.headers.get("www-authenticate")).toMatch(/Bearer/);
    const bogus = await mcp(worker, env, "not-a-token", "tools/call", { name: "read_index", arguments: {} });
    expect(bogus.res.status).toBe(401);
    expect(gh.calls.filter((c) => c.url.includes("/repos/"))).toHaveLength(0);
  });

  it("rejects a session whose login is no longer the allowed one", async () => {
    const gh = fakeGitHub({ userLogin: "Fixture-Owner", userId: 2002 });
    const worker = createWorker({ fetch: gh.fetch });
    const token = await login(worker, makeEnv({ ALLOWED_GITHUB_ID: "2002" }));
    const changed = makeEnv({ ALLOWED_GITHUB_LOGIN: "someone-else", ALLOWED_GITHUB_ID: "2002" });
    const r = await mcp(worker, changed, token, "tools/call", { name: "read_index", arguments: {} });
    expect(r.res.status).toBe(403);
    expect(gh.calls.filter((c) => c.url.includes("/repos/"))).toHaveLength(0);
  });

  it("checks the session login again inside the tool layer", async () => {
    const gh = fakeGitHub();
    const result = await callTool("read_index", {}, makeEnv(), { login: "intruder", id: 4242 }, { fetch: gh.fetch });
    expect(result.isError).toBe(true);
    expect(gh.calls).toHaveLength(0);
    const missing = await callTool("read_index", {}, makeEnv(), {}, { fetch: gh.fetch });
    expect(missing.isError).toBe(true);
    expect(gh.calls).toHaveLength(0);
  });

  it("lists exactly the six tools and serves instructions", async () => {
    const worker = createWorker({ fetch: fakeGitHub({ userId: 3003 }).fetch });
    const env = makeEnv({ ALLOWED_GITHUB_ID: "3003" });
    const token = await login(worker, env);
    const init = await initialize(worker, env, token);
    expect(init.res.status).toBe(200);
    expect(init.body.result.instructions).toBe(SERVER_INSTRUCTIONS);
    expect(SERVER_INSTRUCTIONS).toContain("get_instructions");
    expect(SERVER_INSTRUCTIONS).toContain("get_instructions");

    const list = await mcp(worker, env, token, "tools/list");
    const names = (list.body.result.tools as { name: string }[]).map((t) => t.name).sort();
    expect(names).toEqual(
      ["append_to_note", "create_note", "get_instructions", "read_index", "read_note", "search_notes"].sort(),
    );
    expect([...TOOL_NAMES].sort()).toEqual(names);
  });

  it("runs a read tool for an authenticated session", async () => {
    const worker = createWorker({ fetch: fakeGitHub({ userId: 4004 }).fetch });
    const env = makeEnv({ ALLOWED_GITHUB_ID: "4004" });
    const token = await login(worker, env);
    await initialize(worker, env, token);
    const r = await mcp(worker, env, token, "tools/call", {
      name: "read_note",
      arguments: { path: "wiki/concepts/Idea.md" },
    });
    expect(r.body.result.isError).toBeFalsy();
    const page = JSON.parse(r.body.result.content[0].text);
    expect(page.content).toContain("Una nota di prova.");
    expect(page.next_offset).toBeNull();
  });

  it("never exposes the repo token in a response", async () => {
    const worker = createWorker({ fetch: fakeGitHub({ userId: 5005, failRepo: true }).fetch });
    const env = makeEnv({ ALLOWED_GITHUB_ID: "5005" });
    const token = await login(worker, env);
    await initialize(worker, env, token);
    for (const [name, args] of [
      ["read_note", { path: "wiki/concepts/Idea.md" }],
      ["read_index", {}],
      ["get_instructions", {}],
      ["search_notes", { query: "idea" }],
      ["append_to_note", { path: "wiki/concepts/Idea.md", text: "x" }],
    ] as const) {
      const r = await mcp(worker, env, token, "tools/call", { name, arguments: args });
      expect(r.text).not.toContain(REPO_TOKEN);
      expect(r.text).not.toContain("REPO_TOKEN");
      expect(r.body.result.isError).toBe(true);
    }
  });

  it("maps handler errors to short messages without secrets", () => {
    const secrets = [REPO_TOKEN];
    const leaky = new HttpError(500, `GitHub API GET error 500: Bad credentials for Bearer ${REPO_TOKEN}`);
    expect(toolErrorMessage(leaky, secrets)).not.toContain(REPO_TOKEN);
    expect(toolErrorMessage(new HttpError(404, "x"), secrets)).toMatch(/not found/i);
    expect(toolErrorMessage(new ReservedPathError(), secrets)).toBe("Path is not accessible remotely");
    expect(toolErrorMessage(new WritePathError(), secrets)).toMatch(/wiki\//);
    expect(toolErrorMessage(new ConflictError(), secrets)).toMatch(/retry/i);
    expect(toolErrorMessage(new RateLimitError("GitHub rate limit reached; retry later"), secrets)).toMatch(/rate limit/);
    const generic = new Error(`boom https://x-access-token:${REPO_TOKEN}@github.com\n    at foo (bar.ts:1:1)`);
    const msg = toolErrorMessage(generic, secrets);
    expect(msg).not.toContain(REPO_TOKEN);
    expect(msg).not.toContain("at foo");
  });
});

describe("configuration", () => {
  it("fails closed with a generic error when GITHUB_TOKEN is missing", async () => {
    const worker = createWorker({ fetch: fakeGitHub().fetch });
    for (const path of ["/mcp", "/authorize", "/callback", "/oauth/token", "/.well-known/oauth-authorization-server"]) {
      const res = await call(worker, makeEnv({ GITHUB_TOKEN: undefined }), new Request(`${BASE}${path}`));
      expect(res.status).toBe(500);
      const text = await res.text();
      expect(text).not.toContain("GITHUB_TOKEN");
    }
  });

  it("fails closed for any missing secret or binding", async () => {
    const worker = createWorker({ fetch: fakeGitHub().fetch });
    for (const key of [
      "ALLOWED_GITHUB_LOGIN",
      "ALLOWED_GITHUB_ID",
      "GITHUB_OAUTH_CLIENT_ID",
      "GITHUB_OAUTH_CLIENT_SECRET",
      "COOKIE_ENCRYPTION_KEY",
      "PUBLIC_BASE_URL",
      "OAUTH_KV",
      "VAULT_CACHE",
    ] as const) {
      const res = await call(worker, makeEnv({ [key]: undefined }), new Request(`${BASE}/mcp`));
      expect(res.status, key).toBe(500);
    }
    const shortKey = await call(worker, makeEnv({ COOKIE_ENCRYPTION_KEY: "short" }), new Request(`${BASE}/mcp`));
    expect(shortKey.status).toBe(500);
  });

  it("the deployed entry point (no secrets in wrangler.toml) answers 500", async () => {
    const res = await (workerExports as unknown as { default: Fetcher }).default.fetch(new Request(`${BASE}/mcp`));
    expect(res.status).toBe(500);
    expect(await res.text()).not.toMatch(/GITHUB|TOKEN|SECRET/);
  });
});

describe("identity pinned by login AND numeric id", () => {
  it("callback: right login with the wrong id gets 403 and no grant", async () => {
    const gh = fakeGitHub({ userLogin: "Fixture-Owner", userId: 7007 });
    const { callback } = await startLogin(createWorker({ fetch: gh.fetch }), makeEnv({ ALLOWED_GITHUB_ID: "7008" }));
    expect(callback.status).toBe(403);
    expect(callback.headers.get("location")).toBeNull();
    expect(await grantKeys("grant:github-7007:")).toHaveLength(0);
  });

  it("callback: wrong login with the right id gets 403 and no grant", async () => {
    const gh = fakeGitHub({ userLogin: "someone-renamed", userId: 7009 });
    const { callback } = await startLogin(createWorker({ fetch: gh.fetch }), makeEnv({ ALLOWED_GITHUB_ID: "7009" }));
    expect(callback.status).toBe(403);
    expect(await grantKeys("grant:github-7009:")).toHaveLength(0);
  });

  it("MCP endpoint: a session whose id is no longer the allowed one gets 403", async () => {
    const gh = fakeGitHub({ userId: 7010 });
    const worker = createWorker({ fetch: gh.fetch });
    const token = await login(worker, makeEnv({ ALLOWED_GITHUB_ID: "7010" }));
    const r = await mcp(worker, makeEnv({ ALLOWED_GITHUB_ID: "7011" }), token, "tools/call", { name: "read_index", arguments: {} });
    expect(r.res.status).toBe(403);
    expect(gh.calls.filter((c) => c.url.includes("/repos/"))).toHaveLength(0);
  });

  it("tool layer: rejects right login with wrong or missing id, and wrong login with right id", async () => {
    const gh = fakeGitHub();
    for (const props of [
      { login: "Fixture-Owner", id: 4243 },
      { login: "Fixture-Owner" },
      { login: "Fixture-Owner", id: "4242" },
      { login: "someone-renamed", id: 4242 },
    ]) {
      const r = await callTool("read_index", {}, makeEnv(), props, { fetch: gh.fetch });
      expect(r.isError, JSON.stringify(props)).toBe(true);
    }
    expect(gh.calls).toHaveLength(0);
    const ok = await callTool("read_index", {}, makeEnv(), { login: "Fixture-Owner", id: 4242 }, { fetch: gh.fetch });
    expect(ok.isError).toBeFalsy();
  });

  it("fails closed when ALLOWED_GITHUB_ID is not a numeric id", async () => {
    const worker = createWorker({ fetch: fakeGitHub().fetch });
    for (const bad of ["", "abc", "12a", "-1", "1".repeat(21), "4242 ", "PLACEHOLDER"]) {
      const res = await call(worker, makeEnv({ ALLOWED_GITHUB_ID: bad }), new Request(`${BASE}/`));
      expect(res.status, bad).toBe(500);
    }
    expect((await call(worker, makeEnv(), new Request(`${BASE}/`))).status).toBe(200);
  });
});

describe("dynamic client registration limits", () => {
  const kv = () => (bindings as unknown as { OAUTH_KV: KVNamespace }).OAUTH_KV;
  const clientCount = async () => (await kv().list({ prefix: "client:" })).keys.length;
  const metadata = (extra: Record<string, unknown> = {}) =>
    JSON.stringify({ client_name: "Big client", redirect_uris: [CLIENT_REDIRECT], token_endpoint_auth_method: "none", ...extra });

  it("rejects an oversized registration body with 413 and stores nothing", async () => {
    const worker = createWorker({ fetch: fakeGitHub().fetch });
    const before = await clientCount();
    const body = metadata({ padding: "x".repeat(MAX_REGISTRATION_BODY_BYTES) });
    const res = await call(worker, makeEnv(), new Request(`${BASE}/oauth/register`, { method: "POST", headers: { "content-type": "application/json" }, body }));
    expect(res.status).toBe(413);
    expect(await clientCount()).toBe(before);
  });

  it("rejects an oversized streamed body without Content-Length", async () => {
    const worker = createWorker({ fetch: fakeGitHub().fetch });
    const before = await clientCount();
    const chunk = new TextEncoder().encode("x".repeat(1024));
    let sent = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent++ < MAX_REGISTRATION_BODY_BYTES / 1024 + 4) controller.enqueue(chunk);
        else controller.close();
      },
    });
    const req = new Request(`${BASE}/oauth/register`, { method: "POST", headers: { "content-type": "application/json" }, body: stream });
    expect(req.headers.get("content-length")).toBeNull();
    const res = await call(worker, makeEnv(), req);
    expect(res.status).toBe(413);
    expect(await clientCount()).toBe(before);
  });

  it("accepts a normal registration and stores it with the short TTL", async () => {
    expect(CLIENT_REGISTRATION_TTL_SECONDS).toBe(7 * 24 * 3600);
    const worker = createWorker({ fetch: fakeGitHub().fetch });
    const res = await call(worker, makeEnv(), new Request(`${BASE}/oauth/register`, { method: "POST", headers: { "content-type": "application/json" }, body: metadata() }));
    expect(res.status).toBe(201);
    const { client_id } = (await res.json()) as { client_id: string };
    const key = (await kv().list({ prefix: `client:${client_id}` })).keys[0];
    expect(key.expiration).toBeDefined();
    const ttl = key.expiration! - Math.floor(Date.now() / 1000);
    expect(ttl).toBeGreaterThan(CLIENT_REGISTRATION_TTL_SECONDS - 120);
    expect(ttl).toBeLessThanOrEqual(CLIENT_REGISTRATION_TTL_SECONDS + 5);
  });
});

describe("server instructions", () => {
  it("say that meeting processing and routines are not done remotely", () => {
    const line = SERVER_INSTRUCTIONS.split("\n").find((l) => /meeting/i.test(l));
    expect(line).toBeDefined();
    expect(line).toMatch(/routines/i);
    expect(line).toMatch(/computer/);
  });
});
