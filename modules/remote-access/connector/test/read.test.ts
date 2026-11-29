import { describe, expect, it } from "vitest";
import {
  PAGE_SIZE,
  get_instructions,
  read_index,
  read_note,
  search_notes,
  TOOL_DESCRIPTIONS,
  type ReadContext,
} from "../src/tools/read";
import { buildIndex } from "../src/search";
import { ReservedPathError } from "../src/policy";
import { GitHubClient } from "../src/github";
import type { Config } from "../src/config";

const cfg: Config = {
  repo: "owner/vault",
  branch: "main",
  allowedLogin: "someone",
  allowedId: "4242",
  reservedSegments: ["Salute", "Logs", "Privato"],
  instructionsPath: "_kit/INSTRUCTIONS.md",
};

function makeCtx(files: Record<string, string>): ReadContext {
  const client = {
    async getHead() {
      return { commitSha: "c1", treeSha: "t1" };
    },
    async listTree() {
      return Object.keys(files).map((path) => ({ path, sha: "s", size: files[path].length }));
    },
    async getFile(path: string) {
      if (!(path in files)) throw new Error(`GitHub 404 for ${path}`);
      return { content: files[path], sha: "s" };
    },
  } as unknown as GitHubClient;
  return { client, cfg, index: () => buildIndex(client, cfg) };
}

const FILES: Record<string, string> = {
  "Note/Cucina.md": "# Cucina\nLa carbonara richiede guanciale.",
  "Note/Altro.md": "# Altro\nVedi Salute/Analisi.md per i valori.\nRiga normale.\nLink [[Salute/Analisi]] qui.",
  "Salute/Analisi.md": "# Analisi\ncolesterolo riservato",
  "Logs/2026-10-24.md": "diario",
  "index.md": "# Indice\n- [[Note/Cucina]] cucina\n- [[Salute/Analisi]] esami segreti\n- [Log](Logs/2026-10-24.md) diario",
  "_kit/INSTRUCTIONS.md": "# Istruzioni\nSegui le regole. Anche Salute/Analisi.md resta nel testo.",
};

describe("search_notes", () => {
  it("returns hits from the index and never reserved notes", async () => {
    const ctx = makeCtx(FILES);
    const hits = await search_notes(ctx, "carbonara");
    expect(hits.map((h) => h.path)).toEqual(["Note/Cucina.md"]);
    expect(await search_notes(ctx, "colesterolo")).toEqual([]);
  });
});

describe("read_note", () => {
  it("returns the note in a single page when short", async () => {
    const r = await read_note(makeCtx(FILES), "Note/Cucina.md");
    expect(r).toEqual({ content: FILES["Note/Cucina.md"], next_offset: null });
  });

  it("read_note rejects reserved paths with ReservedPathError", async () => {
    const ctx = makeCtx(FILES);
    for (const p of ["Salute/Analisi.md", "salute/x.md", "Note/../Logs/2026-10-24.md", ".obsidian/app.json", "Note/%2e%2e/Salute/Analisi.md"]) {
      await expect(read_note(ctx, p)).rejects.toBeInstanceOf(ReservedPathError);
    }
  });

  it("rejects an empty path", async () => {
    const ctx = makeCtx(FILES);
    for (const p of ["", "/", ".", "Note/.."]) {
      await expect(read_note(ctx, p)).rejects.toBeInstanceOf(ReservedPathError);
    }
  });

  it("reserved errors are identical whether or not the path exists; missing allowed paths differ", async () => {
    const ctx = makeCtx(FILES);
    const a = await read_note(ctx, "Salute/Analisi.md").then(() => new Error("no error"), (e: Error) => e);
    const b = await read_note(ctx, "Salute/Inesistente.md").then(() => new Error("no error"), (e: Error) => e);
    expect(a).toBeInstanceOf(ReservedPathError);
    expect(a.message).toBe(b.message);
    const c = await read_note(ctx, "Note/Inesistente.md").then(() => new Error("no error"), (e: Error) => e);
    expect(c).not.toBeInstanceOf(ReservedPathError);
    expect(c.message).not.toBe(a.message);
  });

  it("replaces lines naming reserved paths or links with the placeholder", async () => {
    const r = await read_note(makeCtx(FILES), "Note/Altro.md");
    expect(r.content).toBe(
      "# Altro\n[riga omessa: riferimento a contenuto riservato]\nRiga normale.\nLink […] qui.",
    );
  });

  it("read_note paginates a long note until next_offset is null and concatenates to the full text", async () => {
    const long = Array.from({ length: PAGE_SIZE / 10 + 500 }, (_, i) => `riga ${i}`).join("\n") + "\n";
    const ctx = makeCtx({ ...FILES, "Note/Lunga.md": long });
    let offset: number | undefined;
    let acc = "";
    let pages = 0;
    for (;;) {
      const r = await read_note(ctx, "Note/Lunga.md", offset);
      acc += r.content;
      pages++;
      if (r.next_offset === null) break;
      offset = r.next_offset;
    }
    expect(pages).toBeGreaterThan(1);
    expect(acc).toBe(long);
  });

  it("does not split a surrogate pair at a page boundary", async () => {
    const text = "a".repeat(PAGE_SIZE - 1) + "😀".repeat(5) + "fine";
    const ctx = makeCtx({ ...FILES, "Note/Emoji.md": text });
    const first = await read_note(ctx, "Note/Emoji.md");
    expect(first.next_offset).not.toBeNull();
    const last = first.content.charCodeAt(first.content.length - 1);
    expect(last >= 0xd800 && last <= 0xdbff).toBe(false);
    const second = await read_note(ctx, "Note/Emoji.md", first.next_offset!);
    expect(first.content + second.content).toBe(text.slice(0, first.content.length + second.content.length));
    let acc = first.content + second.content;
    let off = second.next_offset;
    while (off !== null) {
      const r = await read_note(ctx, "Note/Emoji.md", off);
      acc += r.content;
      off = r.next_offset;
    }
    expect(acc).toBe(text);
  });

  it("rejects invalid offsets and returns empty past the end", async () => {
    const ctx = makeCtx(FILES);
    await expect(read_note(ctx, "Note/Cucina.md", -1)).rejects.toThrow();
    await expect(read_note(ctx, "Note/Cucina.md", 1.5)).rejects.toThrow();
    expect(await read_note(ctx, "Note/Cucina.md", 100000)).toEqual({ content: "", next_offset: null });
  });
});

describe("read_index", () => {
  it("omits lines referencing reserved notes with the placeholder", async () => {
    const r = await read_index(makeCtx(FILES));
    expect(r.next_offset).toBeNull();
    expect(r.content).toBe(
      "# Indice\n- [[Note/Cucina]] cucina\n[riga omessa: riferimento a contenuto riservato]\n[riga omessa: riferimento a contenuto riservato]",
    );
  });
});

describe("index notes with plain-name links", () => {
  const IDX = "# Indice\n- [[Note/Cucina]] cucina\n- [[Analisi]] colesterolo 240, referto oncologico\n- fine";
  const files = { ...FILES, "index.md": IDX, "Progetti/index.md": IDX };
  const expected = "# Indice\n- [[Note/Cucina]] cucina\n[riga omessa: riferimento a contenuto riservato]\n- fine";
  it("read_index drops the plain-name reserved link line", async () => {
    expect((await read_index(makeCtx(files))).content).toBe(expected);
  });
  it("read_note drops it for index.md and nested index.md", async () => {
    expect((await read_note(makeCtx(files), "index.md")).content).toBe(expected);
    expect((await read_note(makeCtx(files), "Progetti/index.md")).content).toBe(expected);
  });
});

describe("get_instructions policy", () => {
  it("rejects an instructions path in a reserved folder", async () => {
    const ctx = makeCtx(FILES);
    ctx.cfg = { ...cfg, instructionsPath: "Salute/Analisi.md" };
    await expect(get_instructions(ctx)).rejects.toBeInstanceOf(ReservedPathError);
  });
  it("rejects an empty instructions path", async () => {
    const ctx = makeCtx(FILES);
    ctx.cfg = { ...cfg, instructionsPath: "" };
    await expect(get_instructions(ctx)).rejects.toBeInstanceOf(ReservedPathError);
  });
});

describe("get_instructions", () => {
  it("get_instructions returns the agent instructions note", async () => {
    const r = await get_instructions(makeCtx(FILES));
    expect(r.content).toBe(FILES["_kit/INSTRUCTIONS.md"]);
    expect(r.next_offset).toBeNull();
  });
});

describe("no reserved path in clear in anything returned", () => {
  it("does not leak reserved paths or names via reads, errors or search", async () => {
    const ctx = makeCtx(FILES);
    const out: string[] = [];
    out.push(JSON.stringify(await read_note(ctx, "Note/Altro.md")));
    out.push(JSON.stringify(await read_index(ctx)));
    out.push(JSON.stringify(await search_notes(ctx, "Altro")));
    out.push((await read_note(ctx, "Salute/Analisi.md").then(() => new Error("no error"), (e: Error) => e)).message);
    const all = out.join("\n");
    for (const needle of ["Salute", "Analisi", "Logs", "2026-10-24"]) expect(all).not.toContain(needle);
  });
});

describe("descriptions", () => {
  it("exposes a short English description per tool", () => {
    for (const k of ["search_notes", "read_note", "read_index", "get_instructions"] as const) {
      expect(TOOL_DESCRIPTIONS[k].length).toBeGreaterThan(10);
    }
  });
});

// Client reale con fetch finto: ?ref=<ramo> serve contenuto VECCHIO, ?ref=<sha del commit> quello giusto.
function pinnedClient(fresh: Record<string, string>, stale: Record<string, string>) {
  const API = "https://api.github.com/repos/owner/vault";
  const json = (d: unknown, status = 200) => new Response(JSON.stringify(d), { status, headers: { "content-type": "application/json" } });
  const b64 = (t: string) => btoa(String.fromCharCode(...new TextEncoder().encode(t)));
  const refs: string[] = [];
  const fetchFn = (async (input: string) => {
    const url = String(input);
    if (url === `${API}/git/ref/heads/main`) return json({ object: { sha: "c9" } });
    if (url === `${API}/git/commits/c9`) return json({ tree: { sha: "t9" } });
    if (url.startsWith(`${API}/git/trees/t9`)) {
      return json({ tree: Object.keys(fresh).map((path) => ({ path, type: "blob", mode: "100644", sha: "s", size: 1 })) });
    }
    if (url.startsWith(`${API}/contents/`)) {
      const [rawPath, query] = url.slice(`${API}/contents/`.length).split("?");
      const path = decodeURIComponent(rawPath);
      const ref = new URLSearchParams(query).get("ref")!;
      refs.push(ref);
      const src = ref === "c9" ? fresh : stale;
      if (!(path in src)) return json({ message: "Not Found" }, 404);
      return json({ type: "file", path, sha: "s", encoding: "base64", content: b64(src[path]) });
    }
    return json({ message: "Not Found" }, 404);
  }) as unknown as typeof fetch;
  return { client: new GitHubClient(cfg, "tok", fetchFn), refs };
}

describe("read_note / read_index read pinned content", () => {
  it("serve the content of the resolved head commit, not a stale branch read", async () => {
    const fresh = { "Note/A.md": "testo nuovo", "index.md": "# Indice nuovo" };
    const { client, refs } = pinnedClient(fresh, { "Note/A.md": "testo vecchio", "index.md": "# Indice vecchio" });
    const ctx: ReadContext = { client, cfg, index: () => buildIndex(client, cfg) };
    expect((await read_note(ctx, "Note/A.md")).content).toBe("testo nuovo");
    expect((await read_index(ctx)).content).toBe("# Indice nuovo");
    expect(refs).toEqual(["c9", "c9"]);
  });
});

describe("operational logs are treated like index notes", () => {
  // Configurazione reale: Logs/ NON è riservata. Il connettore scrive "save | <titolo> -> [[link]]":
  // se la nota viene poi spostata in una cartella riservata, il link accorciato nomina la nota riservata.
  const cfgLogs: Config = { ...cfg, reservedSegments: ["Salute", "Privato"] };
  const LOG = "# 2026-11-03\n\n**09:00** - save | Cucina -> [[Note/Cucina]]\n\n**10:00** - save | Esami sangue -> [[Esami sangue]]\n";
  const PATHS = ["Logs/2026-11-03.md", "log.md", "Progetti/Logs/2026-11-03.md", "logs/2026-11-04.md", "LOG.md", "Logs/2026/11/03.md"];
  const files = (): Record<string, string> => ({
    ...Object.fromEntries(PATHS.map((p) => [p, LOG])),
    "Note/Cucina.md": "# Cucina\nricette",
    "Salute/Esami sangue.md": "# Esami sangue\nriservato",
  });
  const ctxFor = () => {
    const c = makeCtx(files());
    c.cfg = cfgLogs;
    c.index = () => buildIndex(c.client, cfgLogs);
    return c;
  };

  it("read_note drops log lines whose link names a reserved note and keeps the others", async () => {
    const ctx = ctxFor();
    for (const path of PATHS) {
      const { content } = await read_note(ctx, path);
      expect(content, path).not.toMatch(/esami sangue/i);
      expect(content, path).toContain("**09:00** - save | Cucina -> [[Note/Cucina]]");
      expect(content, path).toContain("[riga omessa: riferimento a contenuto riservato]");
    }
  });

  it("search_notes does not find the reserved name through a log, and still finds allowed log lines", async () => {
    const ctx = ctxFor();
    expect(await search_notes(ctx, "esami sangue")).toEqual([]);
    const hits = (await search_notes(ctx, "save cucina", 50)).map((h) => h.path);
    for (const path of PATHS) expect(hits, path).toContain(path);
  });

  it("an ordinary note is not treated as a catalog", async () => {
    const c = makeCtx({ ...files(), "Note/Logbook.md": LOG, "Note/catalog-logs.md": LOG });
    c.cfg = cfgLogs;
    for (const path of ["Note/Logbook.md", "Note/catalog-logs.md"]) {
      const { content } = await read_note(c, path);
      expect(content).toContain("save | Esami sangue -> […]");
    }
  });
});
