import { describe, expect, it } from "vitest";
import {
  ALLOWED_WRITE_PREFIXES,
  WRITE_TOOL_DESCRIPTIONS,
  WritePathError,
  append_to_note,
  create_note,
  writeTools,
  type WriteContext,
} from "../src/tools/write";
import { ConflictError, GitHubClient, HttpError, NonUtf8Error, NotAFileError, RateLimitError } from "../src/github";
import { InvalidPathError, ReservedPathError } from "../src/policy";
import type { Config } from "../src/config";

const cfg: Config = {
  repo: "owner/vault",
  branch: "main",
  allowedLogin: "someone",
  allowedId: "4242",
  reservedSegments: ["Salute", "Logs", "Privato"],
  instructionsPath: "wiki/concepts/AI Agent Instructions.md",
};

// 2026-11-03 14:05 a Roma (CET)
const NOW = new Date("2026-11-03T13:05:00Z");

const INDEX = "# Index\n\n## wiki/entities\n- [[wiki/entities/Anna]] - anna\n\n## wiki/concepts\n- [[wiki/concepts/X]] - x\n";

type Commit = { changes: { path: string; content: string }[]; message: string; base: string };

function makeCtx(initial: Record<string, string>, opts: { conflicts?: number; onConflict?: (f: Record<string, string>) => void; commitError?: Error } = {}) {
  const files: Record<string, string> = { "index.md": INDEX, ...initial };
  const commits: Commit[] = [];
  const reads: string[] = [];
  let head = 1;
  let conflicts = opts.conflicts ?? 0;
  const client = {
    async getHead() {
      return { commitSha: `c${head}`, treeSha: `t${head}` };
    },
    async listTree() {
      return Object.keys(files).map((path) => ({ path, sha: "s", size: files[path].length }));
    },
    async getFile(path: string) {
      reads.push(path);
      if (!(path in files)) throw new HttpError(404, "GitHub API GET error 404: Not Found");
      return { content: files[path], sha: "s" };
    },
    async commit(changes: { path: string; content: string }[], message: string, base: string) {
      commits.push({ changes, message, base });
      if (opts.commitError) throw opts.commitError;
      if (conflicts > 0) {
        conflicts--;
        head++;
        opts.onConflict?.(files);
        throw new ConflictError();
      }
      for (const c of changes) files[c.path] = c.content;
      head++;
      return `new${head}`;
    },
  } as unknown as GitHubClient;
  const ctx: WriteContext = { client, cfg, now: () => NOW };
  return { ctx, files, commits, reads };
}

const ARGS = { path: "wiki/entities/Marco.md", type: "entity", tags: ["persona"], summary: "Marco, collega.", body: "# Marco\nNote." };

describe("create_note", () => {
  it("writes note, index line and log line in one commit", async () => {
    const { ctx, files, commits } = makeCtx({});
    await create_note(ctx, ARGS);
    expect(commits).toHaveLength(1);
    expect(commits[0].base).toBe("c1");
    expect(commits[0].message).toBe("second-brain-remote: create wiki/entities/Marco.md");
    expect(commits[0].changes.map((c) => c.path).sort()).toEqual(["Logs/2026-11-03.md", "index.md", "wiki/entities/Marco.md"]);
    const note = files["wiki/entities/Marco.md"];
    expect(note.startsWith('---\ntype: "entity"\ndate: 2026-11-03\ntags:\n  - "persona"\nai-first: true\n---\n\n## For future agent\nMarco, collega.\n')).toBe(true);
    expect(note).toContain("# Marco\nNote.");
    expect(files["index.md"]).toBe(
      "# Index\n\n## wiki/entities\n- [[wiki/entities/Anna]] - anna\n- [[wiki/entities/Marco]] - Marco, collega.\n\n## wiki/concepts\n- [[wiki/concepts/X]] - x\n",
    );
    expect(files["Logs/2026-11-03.md"]).toContain("**14:05** - save | Marco -> [[wiki/entities/Marco]]\n");
  });

  it("appends the log line to an existing log and creates one when missing", async () => {
    const a = makeCtx({ "Logs/2026-11-03.md": "# 2026-11-03\n\n**08:57** - x | y -> [[z]]\n" });
    await create_note(a.ctx, ARGS);
    expect(a.files["Logs/2026-11-03.md"]).toBe("# 2026-11-03\n\n**08:57** - x | y -> [[z]]\n\n**14:05** - save | Marco -> [[wiki/entities/Marco]]\n");
    const b = makeCtx({});
    await create_note(b.ctx, ARGS);
    expect(b.files["Logs/2026-11-03.md"]).toMatch(/^---\ntype: log\ndate: 2026-11-03\n[\s\S]*---\n\n# 2026-11-03\n\n\*\*14:05\*\* - save/);
  });

  it("creates a missing index section and leaves other sections untouched", async () => {
    const { ctx, files } = makeCtx({});
    await create_note(ctx, { ...ARGS, path: "wiki/projects/P.md" });
    expect(files["index.md"]).toBe(INDEX + "\n## wiki/projects\n- [[wiki/projects/P]] - Marco, collega.\n");
  });

  it("uses the existing Inbox/ section", async () => {
    const { ctx, files } = makeCtx({ "index.md": "## Inbox/\n_(x)_\n\n- [[Inbox/A]] - a\n" });
    await create_note(ctx, { ...ARGS, path: "Inbox/N.md" });
    expect(files["index.md"]).toBe("## Inbox/\n_(x)_\n\n- [[Inbox/A]] - a\n- [[Inbox/N]] - Marco, collega.\n");
  });

  it("truncates the index description to one short line", async () => {
    const { ctx, files } = makeCtx({});
    await create_note(ctx, { ...ARGS, summary: "Prima riga\nseconda riga " + "x".repeat(500) });
    const line = files["index.md"].split("\n").find((l) => l.includes("[[wiki/entities/Marco]]"))!;
    expect(line.length).toBeLessThan(200);
    expect(line.startsWith("- [[wiki/entities/Marco]] - Prima riga seconda riga")).toBe(true);
  });

  it("refuses an existing path and writes nothing", async () => {
    const { ctx, commits } = makeCtx({ "wiki/entities/Marco.md": "old" });
    await expect(create_note(ctx, ARGS)).rejects.toThrow(/already exists/);
    expect(commits).toHaveLength(0);
  });

  it("refuses reserved paths", async () => {
    const { ctx, commits } = makeCtx({});
    for (const path of ["Salute/Analisi.md", "wiki/Privato/x.md", "Logs/2026-11-03.md", ".obsidian/x.md", "wiki/../Salute/x.md", "%53alute/x.md"]) {
      await expect(create_note(ctx, { ...ARGS, path })).rejects.toBeInstanceOf(ReservedPathError);
    }
    expect(commits).toHaveLength(0);
  });

  it("refuses paths outside wiki/ and Inbox/ with a non-leaky error", async () => {
    const { ctx, commits } = makeCtx({});
    for (const path of ["boards/Board.md", "raw/x.md", "index.md", "log.md", "_CLAUDE.md", "AGENTS.md", "templates/t.md", "Bases/p.base", "Other/x.md", "wiki/entities/Marco.txt", "wiki/", "wiki/.md", "Wiki/x.md", "wiki/a[b].md"]) {
      const err = await create_note(ctx, { ...ARGS, path }).catch((e) => e);
      expect(err, path).toBeInstanceOf(WritePathError);
      expect(err).not.toBeInstanceOf(ReservedPathError);
      expect(err.message).not.toMatch(/Salute|Privato/);
    }
    await expect(create_note(ctx, { ...ARGS, path: "" })).rejects.toBeInstanceOf(WritePathError);
    await expect(create_note(ctx, { ...ARGS, path: "wiki/../../x.md" })).rejects.toBeInstanceOf(ReservedPathError);
    await expect(create_note(ctx, { ...ARGS, path: "wiki/a|b.md" })).rejects.toBeInstanceOf(ReservedPathError); // invalid character
    expect(commits).toHaveLength(0);
    expect(ALLOWED_WRITE_PREFIXES).toEqual(["wiki/", "Inbox/"]);
  });

  it("rejects empty summary, frontmatter-fenced body and oversized input", async () => {
    const { ctx, commits } = makeCtx({});
    await expect(create_note(ctx, { ...ARGS, summary: "  " })).rejects.toThrow(/summary/);
    await expect(create_note(ctx, { ...ARGS, body: "---\nevil: 1\n---\nx" })).rejects.toThrow(/frontmatter/);
    await expect(create_note(ctx, { ...ARGS, body: "\n \r\n---\nx" })).rejects.toThrow(/frontmatter/);
    await expect(create_note(ctx, { ...ARGS, summary: "x".repeat(2001) })).rejects.toThrow(/too long/);
    await expect(create_note(ctx, { ...ARGS, body: "x".repeat(100001) })).rejects.toThrow(/too long/);
    await expect(create_note(ctx, { ...ARGS, type: "" })).rejects.toThrow(/type/);
    await expect(create_note(ctx, { ...ARGS, tags: "a" as unknown as string[] })).rejects.toThrow(/tags/);
    expect(commits).toHaveLength(0);
  });

  it("neutralises YAML injection in type and tags", async () => {
    const { ctx, files } = makeCtx({});
    await create_note(ctx, { ...ARGS, type: 'x"\nai-first: false', tags: ["a: b", "c\n---\nowned: true", "#d"] });
    const note = files["wiki/entities/Marco.md"];
    const fm = note.split("\n---\n")[0];
    expect(fm).not.toMatch(/^owned:/m);
    expect(fm.match(/^ai-first:/gm)).toHaveLength(1);
    expect(note.split("\n").filter((l) => l === "---")).toHaveLength(2);
  });

  it("retries once on ConflictError and succeeds", async () => {
    const { ctx, commits, files } = makeCtx({}, { conflicts: 1 });
    await create_note(ctx, ARGS);
    expect(commits).toHaveLength(2);
    expect(commits[0].base).toBe("c1");
    expect(commits[1].base).toBe("c2");
    expect(files["wiki/entities/Marco.md"]).toBeDefined();
  });

  it("recomputes the existence check on retry", async () => {
    const { ctx, commits, files } = makeCtx({}, { conflicts: 1, onConflict: (f) => (f["wiki/entities/Marco.md"] = "made on the Mac") });
    await expect(create_note(ctx, ARGS)).rejects.toThrow(/already exists/);
    expect(commits).toHaveLength(1);
    expect(files["wiki/entities/Marco.md"]).toBe("made on the Mac");
  });

  it("re-reads index and log from the new head on retry", async () => {
    const { ctx, files } = makeCtx({}, { conflicts: 1, onConflict: (f) => (f["index.md"] = INDEX.replace("anna", "anna2")) });
    await create_note(ctx, ARGS);
    expect(files["index.md"]).toContain("anna2");
    expect(files["index.md"]).toContain("[[wiki/entities/Marco]]");
  });

  it("fails without partial commit after two conflicts", async () => {
    const { ctx, commits, files } = makeCtx({}, { conflicts: 5 });
    await expect(create_note(ctx, ARGS)).rejects.toBeInstanceOf(ConflictError);
    expect(commits.length).toBeLessThanOrEqual(2);
    expect(commits).toHaveLength(2);
    expect(files["wiki/entities/Marco.md"]).toBeUndefined();
  });

  it("does not retry rate limits or other errors", async () => {
    const a = makeCtx({}, { commitError: new RateLimitError("slow") });
    await expect(create_note(a.ctx, ARGS)).rejects.toBeInstanceOf(RateLimitError);
    expect(a.commits).toHaveLength(1);
    const b = makeCtx({}, { commitError: new Error("boom") });
    await expect(create_note(b.ctx, ARGS)).rejects.toThrow("boom");
    expect(b.commits).toHaveLength(1);
  });

  it("propagates non-404 read errors instead of treating them as missing", async () => {
    const { ctx, commits } = makeCtx({});
    (ctx.client as unknown as { getFile: unknown }).getFile = async () => {
      throw new HttpError(500, "boom");
    };
    await expect(create_note(ctx, ARGS)).rejects.toThrow("boom");
    expect(commits).toHaveLength(0);
  });
});

describe("append_to_note", () => {
  const P = "wiki/concepts/X.md";
  it("adds a dated block at the end and keeps existing text unchanged", async () => {
    const { ctx, files, commits } = makeCtx({ [P]: "# X\nTesto.\n" });
    await append_to_note(ctx, { path: P, text: "Nuova riga\nseconda" });
    expect(commits).toHaveLength(1);
    expect(commits[0].message).toBe("second-brain-remote: append wiki/concepts/X.md");
    expect(files[P]).toBe("# X\nTesto.\n\n**2026-11-03 14:05** - added remotely\nNuova riga\nseconda\n");
    expect(files[P].startsWith("# X\nTesto.\n")).toBe(true);
  });

  it("does not touch the index; adds the log line", async () => {
    const { ctx, files, commits } = makeCtx({ [P]: "# X\n" });
    await append_to_note(ctx, { path: P, text: "t" });
    expect(commits[0].changes.map((c) => c.path).sort()).toEqual(["Logs/2026-11-03.md", P]);
    expect(files["index.md"]).toBe(INDEX);
    expect(files["Logs/2026-11-03.md"]).toContain("**14:05** - append | X -> [[wiki/concepts/X]]");
  });

  it("handles empty file, missing final newline and CRLF", async () => {
    const e = makeCtx({ [P]: "" });
    await append_to_note(e.ctx, { path: P, text: "t" });
    expect(e.files[P]).toBe("**2026-11-03 14:05** - added remotely\nt\n");

    const m = makeCtx({ [P]: "no newline" });
    await append_to_note(m.ctx, { path: P, text: "t" });
    expect(m.files[P]).toBe("no newline\n\n**2026-11-03 14:05** - added remotely\nt\n");

    const c = makeCtx({ [P]: "a\r\nb" });
    await append_to_note(c.ctx, { path: P, text: "x\ny" });
    expect(c.files[P]).toBe("a\r\nb\r\n\r\n**2026-11-03 14:05** - added remotely\r\nx\r\ny\r\n");
  });

  it("requires an existing note and an allowed path", async () => {
    const { ctx, commits } = makeCtx({});
    await expect(append_to_note(ctx, { path: P, text: "t" })).rejects.toThrow(/does not exist/);
    expect(commits).toHaveLength(0);
  });

  it("refuses every forbidden path even when the file exists, without committing", async () => {
    const forbidden = ["boards/Board.md", "raw/x.md", "index.md", "log.md", "_CLAUDE.md", "AGENTS.md", "templates/t.md", "Other/x.md", "wiki/x.txt", "Bases/p.base"];
    const { ctx, commits } = makeCtx(Object.fromEntries(forbidden.map((f) => [f, "x\n"])));
    for (const path of forbidden) {
      const err = await append_to_note(ctx, { path, text: "t" }).catch((e) => e);
      expect(err, path).toBeInstanceOf(WritePathError);
    }
    const r = makeCtx({ "Logs/2026-11-03.md": "x\n", ".obsidian/a.md": "x\n" });
    for (const path of ["Logs/2026-11-03.md", ".obsidian/a.md"]) {
      await expect(append_to_note(r.ctx, { path, text: "t" })).rejects.toBeInstanceOf(ReservedPathError);
      expect(r.commits).toHaveLength(0);
    }
    expect(commits).toHaveLength(0);
  });

  it("refuses reserved and empty append paths", async () => {
    const { ctx, commits } = makeCtx({});
    await expect(append_to_note(ctx, { path: "Salute/a.md", text: "t" })).rejects.toBeInstanceOf(ReservedPathError);
    await expect(append_to_note(ctx, { path: "", text: "t" })).rejects.toBeInstanceOf(WritePathError);
    expect(commits).toHaveLength(0);
  });

  it("rejects empty and oversized text", async () => {
    const { ctx, commits } = makeCtx({ [P]: "x\n" });
    await expect(append_to_note(ctx, { path: P, text: " \n" })).rejects.toThrow(/text/);
    await expect(append_to_note(ctx, { path: P, text: "x".repeat(100001) })).rejects.toThrow(/too long/);
    expect(commits).toHaveLength(0);
  });

  it("retries once on conflict, re-reading the note from the new head", async () => {
    const { ctx, files, commits } = makeCtx({ [P]: "a\n" }, { conflicts: 1, onConflict: (f) => (f[P] = "a\nmac edit\n") });
    await append_to_note(ctx, { path: P, text: "t" });
    expect(commits).toHaveLength(2);
    expect(files[P]).toBe("a\nmac edit\n\n**2026-11-03 14:05** - added remotely\nt\n");
  });

  it("fails after two conflicts without writing", async () => {
    const { ctx, commits, files } = makeCtx({ [P]: "a\n" }, { conflicts: 3 });
    await expect(append_to_note(ctx, { path: P, text: "t" })).rejects.toBeInstanceOf(ConflictError);
    expect(commits).toHaveLength(2);
    expect(files[P]).toBe("a\n");
  });
});

describe("tool surface", () => {
  it("there is no tool to overwrite, move or delete", () => {
    expect([...writeTools].sort()).toEqual(["append_to_note", "create_note"]);
    expect(Object.keys(WRITE_TOOL_DESCRIPTIONS).sort()).toEqual(["append_to_note", "create_note"]);
  });
});

describe("instructions note is not writable", () => {
  it("rejects append and create on cfg.instructionsPath, also with other case or accents", async () => {
    const IP = cfg.instructionsPath;
    const { ctx, commits } = makeCtx({ [IP]: "# Istruzioni\n" });
    for (const path of [IP, IP.toUpperCase().replace(/\.MD$/, ".md"), "wiki/concepts/ai agent instructions.md", "wiki/Concepts/AI Agént Instructions.md"]) {
      expect(await append_to_note(ctx, { path, text: "t" }).catch((e) => e), path).toBeInstanceOf(WritePathError);
      expect(await create_note(ctx, { ...ARGS, path }).catch((e) => e), path).toBeInstanceOf(WritePathError);
    }
    expect(commits).toHaveLength(0);
  });
});

describe("case-only collisions", () => {
  it("rejects a file that differs only by case from an existing one", async () => {
    const { ctx, commits } = makeCtx({ "wiki/entities/Marco.md": "x" });
    await expect(create_note(ctx, { ...ARGS, path: "wiki/entities/marco.md" })).rejects.toThrow(/differs only by case/);
    expect(commits).toHaveLength(0);
  });
  it("rejects a directory that differs only by case from an existing one", async () => {
    const { ctx, commits } = makeCtx({ "wiki/entities/Anna.md": "x" });
    await expect(create_note(ctx, { ...ARGS, path: "wiki/Entities/X.md" })).rejects.toThrow(/differs only by case/);
    expect(commits).toHaveLength(0);
  });
  it("still allows a new file in an existing directory spelled identically", async () => {
    const { ctx, commits } = makeCtx({ "wiki/entities/Anna.md": "x" });
    await create_note(ctx, { ...ARGS, path: "wiki/entities/Zeno.md" });
    expect(commits).toHaveLength(1);
  });
  it("repeats the check on the retry after a conflict", async () => {
    const { ctx, commits, files } = makeCtx({}, { conflicts: 1, onConflict: (f) => (f["wiki/entities/MARCO.md"] = "mac") });
    await expect(create_note(ctx, ARGS)).rejects.toThrow(/differs only by case/);
    expect(commits).toHaveLength(1);
    expect(files["wiki/entities/Marco.md"]).toBeUndefined();
  });
});

// Client reale con fetch finto: verifica i byte realmente committati.
function realCtx(
  bytes: Record<string, number[] | undefined>,
  opts: { modes?: Record<string, string>; contents?: (path: string) => Response | undefined } = {},
) {
  const blobs: string[] = [];
  const b64 = (arr: number[]) => btoa(String.fromCharCode(...arr));
  const json = (d: unknown, status = 200) => new Response(JSON.stringify(d), { status, headers: { "content-type": "application/json" } });
  const API = "https://api.github.com/repos/owner/vault";
  const fetchFn = (async (input: string, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (method === "GET" && url === `${API}/git/ref/heads/main`) return json({ object: { sha: "c1" } });
    if (method === "GET" && url === `${API}/git/commits/c1`) return json({ sha: "c1", tree: { sha: "t1" } });
    if (method === "GET" && url.startsWith(`${API}/git/trees/t1`)) {
      return json({
        tree: Object.keys(bytes).map((path) => ({ path, type: "blob", mode: opts.modes?.[path] ?? "100644", sha: "s", size: 1 })),
      });
    }
    if (method === "GET" && url.startsWith(`${API}/contents/`)) {
      const path = decodeURIComponent(url.slice(`${API}/contents/`.length).split("?")[0]);
      const override = opts.contents?.(path);
      if (override) return override;
      const v = bytes[path];
      if (v === undefined) return json({ message: "Not Found" }, 404);
      if (v.length === 0 && path === "wiki/dir.md") return json([{ type: "file", sha: "z" }]);
      return json({ type: "file", path, sha: "s", encoding: "base64", content: b64(v) });
    }
    if (method === "POST" && url === `${API}/git/blobs`) {
      blobs.push(JSON.parse(String(init!.body)).content);
      return json({ sha: `b${blobs.length}` }, 201);
    }
    if (method === "POST" && url === `${API}/git/trees`) return json({ sha: "tn" }, 201);
    if (method === "POST" && url === `${API}/git/commits`) return json({ sha: "cn" }, 201);
    if (method === "PATCH") return json({});
    return json({ message: "Not Found" }, 404);
  }) as unknown as typeof fetch;
  const client = new GitHubClient(cfg, "tok", fetchFn);
  return { ctx: { client, cfg, now: () => NOW } as WriteContext, blobs };
}
const enc = (s: string) => Array.from(new TextEncoder().encode(s));
const P2 = "wiki/concepts/X.md";
const IDX = enc(INDEX);

describe("byte-exact rewrites (real client)", () => {
  it("keeps a BOM when appending", async () => {
    const { ctx, blobs } = realCtx({ [P2]: [0xef, 0xbb, 0xbf, 0x61, 0x0a], "index.md": IDX });
    await append_to_note(ctx, { path: P2, text: "t" });
    expect(Array.from(new TextEncoder().encode(blobs[0])).slice(0, 5)).toEqual([0xef, 0xbb, 0xbf, 0x61, 0x0a]);
  });
  it("keeps a BOM in index.md and in the daily log", async () => {
    const bom = (s: string) => [0xef, 0xbb, 0xbf, ...enc(s)];
    const { ctx, blobs } = realCtx({ "index.md": bom(INDEX), "Logs/2026-11-03.md": bom("# d\n") });
    await create_note(ctx, ARGS);
    for (const b of blobs.filter((x) => x.includes("Marco") && !x.startsWith("---"))) expect(b.startsWith("\uFEFF")).toBe(true);
    expect(blobs.filter((x) => x.startsWith("\uFEFF"))).toHaveLength(2);
  });
  it("refuses a non-UTF-8 note without committing", async () => {
    const { ctx, blobs } = realCtx({ [P2]: [0x63, 0x61, 0x66, 0xe8, 0x0a], "index.md": IDX });
    await expect(append_to_note(ctx, { path: P2, text: "t" })).rejects.toBeInstanceOf(NonUtf8Error);
    expect(blobs).toHaveLength(0);
  });
  it("refuses a non-UTF-8 index.md or daily log without committing", async () => {
    const bad = [0x63, 0xe8, 0x0a];
    for (const extra of [{ "index.md": bad }, { "index.md": IDX, "Logs/2026-11-03.md": bad }]) {
      const { ctx, blobs } = realCtx(extra);
      await expect(create_note(ctx, ARGS)).rejects.toBeInstanceOf(NonUtf8Error);
      expect(blobs).toHaveLength(0);
    }
  });
  it("create_note refuses a target that exists in the tree as a symlink, even if the contents API says 404", async () => {
    const LINK = "wiki/concepts/Link.md";
    const { ctx, blobs } = realCtx(
      { [LINK]: enc("Salute/Esami.md"), "index.md": IDX },
      { modes: { [LINK]: "120000" }, contents: (p) => (p === LINK ? new Response('{"message":"Not Found"}', { status: 404 }) : undefined) },
    );
    await expect(create_note(ctx, { ...ARGS, path: LINK })).rejects.toBeInstanceOf(NotAFileError);
    expect(blobs).toHaveLength(0);
  });
  it("append_to_note refuses a symlink target, even if the contents API serves it as a file at that path", async () => {
    const LINK = "wiki/concepts/Link.md";
    const { ctx, blobs } = realCtx({ [LINK]: enc("testo riservato\n"), "index.md": IDX }, { modes: { [LINK]: "120000" } });
    await expect(append_to_note(ctx, { path: LINK, text: "t" })).rejects.toBeInstanceOf(NotAFileError);
    expect(blobs).toHaveLength(0);
  });
  it("append_to_note refuses when the contents API answers for another path", async () => {
    const { ctx, blobs } = realCtx(
      { [P2]: enc("a\n"), "index.md": IDX },
      { contents: (p) => (p === P2 ? new Response(JSON.stringify({ type: "file", path: "Salute/X.md", sha: "s", encoding: "base64", content: btoa("r\n") })) : undefined) },
    );
    await expect(append_to_note(ctx, { path: P2, text: "t" })).rejects.toBeInstanceOf(NotAFileError);
    expect(blobs).toHaveLength(0);
  });
  it("treats a directory response as an error, not as a missing file", async () => {
    const { ctx, blobs } = realCtx({ "wiki/dir.md": [], "index.md": IDX });
    await expect(create_note(ctx, { ...ARGS, path: "wiki/dir.md" })).rejects.toBeInstanceOf(NotAFileError);
    await expect(append_to_note(ctx, { path: "wiki/dir.md", text: "t" })).rejects.toBeInstanceOf(NotAFileError);
    expect(blobs).toHaveLength(0);
  });
});

describe("reads pinned to the head commit being written on top of", () => {
  // GitHub può servire ?ref=<ramo> in ritardo rispetto al ref appena letto: solo ?ref=<sha> è affidabile.
  function staleBranchCtx(opts: { conflictOnce?: boolean } = {}) {
    const API = "https://api.github.com/repos/owner/vault";
    const json = (d: unknown, status = 200) => new Response(JSON.stringify(d), { status, headers: { "content-type": "application/json" } });
    const b64 = (t: string) => btoa(String.fromCharCode(...new TextEncoder().encode(t)));
    const LOG = "Logs/2026-11-03.md";
    const fresh: Record<string, string> = {
      "index.md": INDEX.replace("- [[wiki/entities/Anna]] - anna\n", "- [[wiki/entities/Anna]] - anna\n- [[wiki/entities/Bea]] - salvata prima\n"),
      [LOG]: "# 2026-11-03\n\n**13:00** - save | Bea -> [[wiki/entities/Bea]]\n",
      [P2]: "a\nriga del salvataggio precedente\n",
    };
    const stale: Record<string, string> = { "index.md": INDEX, [LOG]: "# 2026-11-03\n", [P2]: "a\n" };
    let head = "c1";
    let patches = 0;
    const blobs: string[] = [];
    const refs: string[] = [];
    const fetchFn = (async (input: string, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (method === "GET" && url === `${API}/git/ref/heads/main`) return json({ object: { sha: head } });
      if (method === "GET" && url.startsWith(`${API}/git/commits/`)) return json({ tree: { sha: `t-${url.split("/").pop()}` } });
      if (method === "GET" && url.startsWith(`${API}/git/trees/`)) {
        return json({ tree: Object.keys(fresh).map((path) => ({ path, type: "blob", mode: "100644", sha: "s", size: 1 })) });
      }
      if (method === "GET" && url.startsWith(`${API}/contents/`)) {
        const [rawPath, query] = url.slice(`${API}/contents/`.length).split("?");
        const path = decodeURIComponent(rawPath);
        const ref = new URLSearchParams(query).get("ref")!;
        refs.push(ref);
        const src = ref === head ? fresh : stale;
        if (!(path in src)) return json({ message: "Not Found" }, 404);
        return json({ type: "file", path, sha: "s", encoding: "base64", content: b64(src[path]) });
      }
      if (method === "POST" && url === `${API}/git/blobs`) {
        blobs.push(JSON.parse(String(init!.body)).content);
        return json({ sha: `b${blobs.length}` }, 201);
      }
      if (method === "POST") return json({ sha: "new" }, 201);
      if (method === "PATCH") {
        if (opts.conflictOnce && patches++ === 0) {
          head = "c2";
          blobs.length = 0;
          return json({ message: "Update is not a fast forward" }, 422);
        }
        return json({});
      }
      return json({ message: "Not Found" }, 404);
    }) as unknown as typeof fetch;
    const client = new GitHubClient(cfg, "tok", fetchFn);
    return { ctx: { client, cfg, now: () => NOW } as WriteContext, blobs, refs, LOG };
  }

  it("create_note rebuilds index.md and the log from the head commit, not from a stale branch read", async () => {
    const { ctx, blobs, refs } = staleBranchCtx();
    await create_note(ctx, ARGS);
    const index = blobs.find((b) => b.startsWith("# Index"))!;
    expect(index).toContain("[[wiki/entities/Bea]]");
    expect(index).toContain("[[wiki/entities/Marco]]");
    const log = blobs.find((b) => b.startsWith("# 2026-11-03"))!;
    expect(log).toContain("save | Bea");
    expect(log).toContain("save | Marco");
    expect(refs.length).toBeGreaterThan(0);
    expect(refs.every((r) => r === "c1")).toBe(true);
  });

  it("append_to_note reads the note from the head commit", async () => {
    const { ctx, blobs, refs } = staleBranchCtx();
    await append_to_note(ctx, { path: P2, text: "t" });
    expect(blobs[0]).toBe("a\nriga del salvataggio precedente\n\n**2026-11-03 14:05** - added remotely\nt\n");
    expect(refs.every((r) => r === "c1")).toBe(true);
  });

  it("re-pins every read to the new head on the retry after a conflict", async () => {
    const { ctx, blobs, refs } = staleBranchCtx({ conflictOnce: true });
    await create_note(ctx, ARGS);
    expect(refs).toContain("c1");
    expect(refs).toContain("c2");
    expect(refs).not.toContain("main");
    expect(blobs.find((b) => b.startsWith("# Index"))).toContain("[[wiki/entities/Bea]]");
  });
});
