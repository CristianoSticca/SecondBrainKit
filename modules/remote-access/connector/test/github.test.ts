import { describe, expect, it } from "vitest";
import { ConflictError, GitHubClient, NotAFileError, RateLimitError } from "../src/github";
import type { Config } from "../src/config";

const cfg: Config = {
  repo: "owner/vault",
  branch: "main",
  allowedLogin: "someone",
  allowedId: "4242",
  reservedSegments: [],
  instructionsPath: "x.md",
};
const TOKEN = "ghp_SECRET_TOKEN_VALUE";

type Call = { method: string; url: string; headers: Record<string, string>; body: any };
type Handler = (call: Call) => Response | undefined;

function json(data: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

function makeFetch(handlers: Handler[]) {
  const calls: Call[] = [];
  const fetchFn = (async (input: any, init?: any) => {
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => (headers[k] = v));
    const call: Call = {
      method: init?.method ?? "GET",
      url: String(input),
      headers,
      body: init?.body ? JSON.parse(init.body) : undefined,
    };
    calls.push(call);
    for (const h of handlers) {
      const r = h(call);
      if (r) return r;
    }
    return json({ message: "Not Found" }, 404);
  }) as unknown as typeof fetch;
  return { fetchFn, calls };
}

const API = "https://api.github.com/repos/owner/vault";

function commitFlowHandlers(refStatus = 200): Handler[] {
  let blob = 0;
  return [
    (c) =>
      c.method === "GET" && c.url === `${API}/git/commits/base1`
        ? json({ sha: "base1", tree: { sha: "tree-base" } })
        : undefined,
    (c) =>
      c.method === "POST" && c.url === `${API}/git/blobs` ? json({ sha: `blob${++blob}` }, 201) : undefined,
    (c) => (c.method === "POST" && c.url === `${API}/git/trees` ? json({ sha: "tree-new" }, 201) : undefined),
    (c) => (c.method === "POST" && c.url === `${API}/git/commits` ? json({ sha: "commit-new" }, 201) : undefined),
    (c) =>
      c.method === "PATCH" && c.url === `${API}/git/refs/heads/main`
        ? refStatus === 200
          ? json({ ref: "refs/heads/main" })
          : json({ message: "Update is not a fast forward" }, refStatus)
        : undefined,
  ];
}

describe("GitHubClient", () => {
  it("commits three files as one commit", async () => {
    const { fetchFn, calls } = makeFetch(commitFlowHandlers());
    const client = new GitHubClient(cfg, TOKEN, fetchFn);
    const sha = await client.commit(
      [
        { path: "a.md", content: "A" },
        { path: "dir/b.md", content: "è B" },
        { path: "c.md", content: "C" },
      ],
      "msg",
      "base1",
    );
    expect(sha).toBe("commit-new");
    expect(calls.filter((c) => c.method === "POST" && c.url.endsWith("/git/commits"))).toHaveLength(1);
    expect(calls.filter((c) => c.url.endsWith("/git/blobs"))).toHaveLength(3);
    const tree = calls.find((c) => c.url.endsWith("/git/trees"))!;
    expect(tree.body.base_tree).toBe("tree-base");
    expect(tree.body.tree).toHaveLength(3);
    expect(tree.body.tree[0]).toMatchObject({ path: "a.md", mode: "100644", type: "blob", sha: "blob1" });
    const commit = calls.find((c) => c.url.endsWith("/git/commits") && c.method === "POST")!;
    expect(commit.body).toMatchObject({ message: "msg", tree: "tree-new", parents: ["base1"] });
    const ref = calls.find((c) => c.method === "PATCH")!;
    expect(ref.body.sha).toBe("commit-new");
    expect(ref.body.force).not.toBe(true);
    // Headers required by GitHub, and nothing else leaks the token
    expect(ref.headers["authorization"]).toBe(`Bearer ${TOKEN}`);
    expect(ref.headers["accept"]).toBe("application/vnd.github+json");
    expect(ref.headers["x-github-api-version"]).toBeTruthy();
    expect(ref.headers["user-agent"]).toBeTruthy();
  });

  it("throws ConflictError when the branch moved", async () => {
    const { fetchFn } = makeFetch(commitFlowHandlers(422));
    const client = new GitHubClient(cfg, TOKEN, fetchFn);
    await expect(client.commit([{ path: "a.md", content: "A" }], "m", "base1")).rejects.toBeInstanceOf(
      ConflictError,
    );
  });

  it("does not retry or force-push on conflict", async () => {
    const { fetchFn, calls } = makeFetch(commitFlowHandlers(422));
    const client = new GitHubClient(cfg, TOKEN, fetchFn);
    await client.commit([{ path: "a.md", content: "A" }], "m", "base1").catch(() => {});
    expect(calls.filter((c) => c.method === "PATCH")).toHaveLength(1);
    expect(calls.find((c) => c.method === "PATCH")!.body.force).not.toBe(true);
  });

  it("encodes names with spaces, accents, # and ?", async () => {
    const { fetchFn, calls } = makeFetch([
      () => json({ path: "wiki/Caffè #1? 100%.md", sha: "fsha", encoding: "base64", content: btoa("hi") }),
    ]);
    const client = new GitHubClient(cfg, TOKEN, fetchFn);
    await client.getFile("wiki/Caffè #1? 100%.md");
    expect(calls[0].url).toBe(
      `${API}/contents/wiki/Caff%C3%A8%20%231%3F%20100%25.md?ref=main`,
    );
  });

  it("throws RateLimitError on 403 with rate limit headers", async () => {
    const reset = String(Math.floor(Date.UTC(2030, 0, 1, 12, 0, 0) / 1000));
    const { fetchFn } = makeFetch([
      () =>
        json({ message: "API rate limit exceeded" }, 403, {
          "x-ratelimit-remaining": "0",
          "x-ratelimit-reset": reset,
        }),
    ]);
    const client = new GitHubClient(cfg, TOKEN, fetchFn);
    const err = await client.getHead().catch((e) => e);
    expect(err).toBeInstanceOf(RateLimitError);
    expect(err.message).toContain("2030-01-01T12:00:00.000Z");
    expect(err.message).not.toContain(TOKEN);
  });

  it("throws RateLimitError on 429", async () => {
    const { fetchFn } = makeFetch([() => json({ message: "slow down" }, 429, { "retry-after": "30" })]);
    const client = new GitHubClient(cfg, TOKEN, fetchFn);
    await expect(client.getHead()).rejects.toBeInstanceOf(RateLimitError);
  });

  it("plain 403 without rate limit headers is a generic error, not RateLimitError", async () => {
    const { fetchFn } = makeFetch([() => json({ message: "Forbidden" }, 403)]);
    const client = new GitHubClient(cfg, TOKEN, fetchFn);
    const err = await client.getHead().catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(RateLimitError);
  });

  it("getHead returns commit and tree sha", async () => {
    const { fetchFn, calls } = makeFetch([
      (c) => (c.url === `${API}/git/ref/heads/main` ? json({ object: { sha: "c1" } }) : undefined),
      (c) => (c.url === `${API}/git/commits/c1` ? json({ sha: "c1", tree: { sha: "t1" } }) : undefined),
    ]);
    const client = new GitHubClient(cfg, TOKEN, fetchFn);
    expect(await client.getHead()).toEqual({ commitSha: "c1", treeSha: "t1" });
    expect(calls).toHaveLength(2);
  });

  it("getFile decodes base64 UTF-8 with newlines", async () => {
    const text = "Ciao è così — 日本語 😀";
    const b64 = btoa(String.fromCharCode(...new TextEncoder().encode(text)));
    const wrapped = b64.replace(/(.{20})/g, "$1\n");
    const { fetchFn } = makeFetch([() => json({ path: "a.md", sha: "s9", encoding: "base64", content: wrapped })]);
    const client = new GitHubClient(cfg, TOKEN, fetchFn);
    expect(await client.getFile("a.md")).toEqual({ content: text, sha: "s9" });
  });

  it("listTree returns only .md blobs", async () => {
    const { fetchFn, calls } = makeFetch([
      () =>
        json({
          truncated: false,
          tree: [
            { path: "a.md", type: "blob", sha: "1", size: 10 },
            { path: "img.png", type: "blob", sha: "2", size: 5 },
            { path: "dir", type: "tree", sha: "3" },
            { path: "dir/b.md", type: "blob", sha: "4", size: 7 },
            { path: "notes.MD.txt", type: "blob", sha: "5", size: 1 },
          ],
        }),
    ]);
    const client = new GitHubClient(cfg, TOKEN, fetchFn);
    expect(await client.listTree("t1")).toEqual([
      { path: "a.md", sha: "1", size: 10 },
      { path: "dir/b.md", sha: "4", size: 7 },
    ]);
    expect(calls[0].url).toBe(`${API}/git/trees/t1?recursive=1`);
  });

  it("listTree drops symlinks (mode 120000) unless includeSymlinks is set", async () => {
    const tree = [
      { path: "a.md", type: "blob", mode: "100644", sha: "1", size: 10 },
      { path: "wiki/x.md", type: "blob", mode: "120000", sha: "2", size: 14 },
    ];
    const { fetchFn } = makeFetch([() => json({ truncated: false, tree })]);
    const client = new GitHubClient(cfg, TOKEN, fetchFn);
    expect((await client.listTree("t1")).map((e) => e.path)).toEqual(["a.md"]);
    const all = await client.listTree("t1", { includeSymlinks: true });
    expect(all.map((e) => [e.path, e.mode])).toEqual([
      ["a.md", "100644"],
      ["wiki/x.md", "120000"],
    ]);
  });

  it("getFile refuses a response for a different path (symlink followed by the contents API)", async () => {
    const { fetchFn } = makeFetch([
      () => json({ type: "file", path: "Salute/Esami.md", sha: "s", encoding: "base64", content: btoa("riservato") }),
    ]);
    const client = new GitHubClient(cfg, TOKEN, fetchFn);
    await expect(client.getFile("wiki/x.md")).rejects.toBeInstanceOf(NotAFileError);
    const missing = makeFetch([() => json({ type: "file", sha: "s", encoding: "base64", content: btoa("x") })]);
    await expect(new GitHubClient(cfg, TOKEN, missing.fetchFn).getFile("wiki/x.md")).rejects.toBeInstanceOf(NotAFileError);
  });

  it("listTree throws a clear error when the tree is truncated", async () => {
    const { fetchFn } = makeFetch([() => json({ truncated: true, tree: [] })]);
    const client = new GitHubClient(cfg, TOKEN, fetchFn);
    await expect(client.listTree("t1")).rejects.toThrow(/truncated/i);
  });

  it("never leaks the token in generic error messages", async () => {
    const { fetchFn } = makeFetch([() => json({ message: "Bad credentials" }, 401)]);
    const client = new GitHubClient(cfg, TOKEN, fetchFn);
    const err = await client.getHead().catch((e) => e);
    expect(String(err.message)).toContain("401");
    expect(String(err.message)).not.toContain(TOKEN);
  });

  it("default fetch is called without the instance as this", async () => {
    const original = globalThis.fetch;
    let seenThis: unknown = "unset";
    globalThis.fetch = function (this: unknown, input: any) {
      seenThis = this;
      if (this !== undefined && this !== globalThis) throw new TypeError("Illegal invocation");
      const url = String(input);
      return Promise.resolve(
        url.endsWith("/git/ref/heads/main")
          ? json({ object: { sha: "c1" } })
          : json({ sha: "c1", tree: { sha: "t1" } }),
      );
    } as typeof fetch;
    try {
      const client = new GitHubClient(cfg, TOKEN);
      expect(await client.getHead()).toEqual({ commitSha: "c1", treeSha: "t1" });
      expect(seenThis === undefined || seenThis === globalThis).toBe(true);
    } finally {
      globalThis.fetch = original;
    }
  });
});
