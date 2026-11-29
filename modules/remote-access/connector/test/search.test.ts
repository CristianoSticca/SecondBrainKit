import { describe, expect, it } from "vitest";
import { FETCH_BUDGET, IndexBuildingError, ReservedMatcher, buildIndex, filterIndexNote, search, type CacheLike, type VaultIndex } from "../src/search";
import { GitHubClient } from "../src/github";
import type { Config } from "../src/config";

const cfg: Config = {
  repo: "owner/vault",
  branch: "main",
  allowedLogin: "someone",
  allowedId: "4242",
  reservedSegments: ["Salute", "Logs", "Privato"],
  instructionsPath: "x.md",
};

class FakeCache implements CacheLike {
  store = new Map<string, string>();
  async get(key: string) {
    return this.store.get(key) ?? null;
  }
  async put(key: string, value: string) {
    this.store.set(key, value);
  }
}

// Impronta finta ma deterministica: stesso contenuto, stessa impronta (come in git).
const shaOf = (content: string) => "b" + content.length + "-" + [...content].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);

function fakeClient(files: Record<string, string>, treeSha = "tree1") {
  const state = { treeSha, files, fetched: [] as string[], active: 0, maxActive: 0 };
  const client = {
    async getHead() {
      return { commitSha: "c-" + state.treeSha, treeSha: state.treeSha };
    },
    async listTree() {
      return Object.keys(state.files).map((path) => ({ path, sha: shaOf(state.files[path]), size: state.files[path].length }));
    },
    async getFile(path: string) {
      state.fetched.push(path);
      state.active++;
      state.maxActive = Math.max(state.maxActive, state.active);
      await new Promise((r) => setTimeout(r, 1));
      state.active--;
      return { content: state.files[path], sha: shaOf(state.files[path]) };
    },
  } as unknown as GitHubClient;
  return { client, state };
}

const FILES: Record<string, string> = {
  "Note/Cucina.md": "---\ntitle: Ricette di cucina\ntags: [cibo]\n---\nLa pasta alla carbonara richiede guanciale e pecorino.",
  "Note/Viaggio.md": "# Viaggio in Perù\nAbbiamo visitato Machu Picchu e Cusco in autunno.",
  "Progetti/Brain.md": "# Brain\nIl secondo cervello in Obsidian. Vedi [[Salute/Analisi]] e [[Note/Cucina]].",
  "Salute/Analisi.md": "# Analisi\nValori del sangue riservati: colesterolo.",
  "Logs/2026-10-24.md": "# Log\nDiario privato segreto.",
  "Note/Riunione.md": "# Riunione\nBudget del progetto e scadenze del trimestre.",
};

describe("buildIndex / search", () => {
  it("never returns notes under a reserved folder", async () => {
    const files = { ...FILES, "salute/Extra.md": "colesterolo", "Sàlute/X.md": "colesterolo", ".obsidian/a.md": "colesterolo" };
    const { client, state } = fakeClient(files);
    const index = await buildIndex(client, cfg);
    const hits = search(index, "colesterolo segreto diario sangue");
    expect(hits).toEqual([]);
    expect(index.notes.map((n) => n.path).sort()).toEqual(["Note/Cucina.md", "Note/Riunione.md", "Note/Viaggio.md", "Progetti/Brain.md"]);
    // reserved notes are not even fetched
    expect(state.fetched.some((p) => /salute|sàlute|logs|obsidian/i.test(p))).toBe(false);
  });

  it("filters reserved links out of index.md", () => {
    const text = [
      "# Indice",
      "- [[Note/Cucina]] - ricette",
      "- [[Salute/Analisi]] - esami",
      "- [[Logs/2026-10-24]] - diario",
      "- [[logs/2026-10-24|Il diario]] - alias",
      "- [[SÀLUTE/Analisi#Valori]] - heading, maiuscole, accenti",
      "- [[Salute/Analisi.md]] - con estensione",
      "- [[%53alute/Analisi]] - codificato",
      "- [[../../etc/passwd]] - non normalizzabile",
      "- [[Note/Viaggio|Peru]] - ok",
      "- [[Note/Aperta - descrizione senza chiusura",
      "Testo libero",
    ].join("\n");
    const out = filterIndexNote(text, cfg.reservedSegments);
    expect(out.split("\n")).toEqual([
      "# Indice",
      "- [[Note/Cucina]] - ricette",
      "- [[Note/Viaggio|Peru]] - ok",
      "Testo libero",
    ]);
  });

  it("snippets do not include wikilink targets under reserved folders", async () => {
    const { client } = fakeClient(FILES);
    const index = await buildIndex(client, cfg);
    const hits = search(index, "secondo cervello obsidian");
    expect(hits[0].path).toBe("Progetti/Brain.md");
    expect(hits[0].snippet).not.toMatch(/Salute|Analisi/);
    expect(hits[0].snippet).toContain("[[Note/Cucina]]"); // il wikilink permesso resta intatto
    expect(hits[0].snippet).not.toContain("[ [");
    // also when the index is tampered with (defence in depth)
    const tampered: VaultIndex = { ...index, notes: index.notes.map((n) => ({ ...n, body: n.body + " [[Logs/2026|x]]" })) };
    for (const h of search(tampered, "brain obsidian")) expect(h.snippet).not.toMatch(/Logs/);
  });

  it("rebuilds when the tree sha changes", async () => {
    const cache = new FakeCache();
    const a = fakeClient(FILES, "tree1");
    await buildIndex(a.client, cfg, cache);
    const n1 = a.state.fetched.length;
    expect(n1).toBe(4);
    await buildIndex(a.client, cfg, cache); // same sha: from cache
    expect(a.state.fetched.length).toBe(n1);
    a.state.treeSha = "tree2";
    a.state.files = { ...FILES, "Note/Nuova.md": "nuova nota" };
    const idx = await buildIndex(a.client, cfg, cache);
    // incrementale: si rilegge solo la nota nuova, le altre vengono dalla cache
    expect(a.state.fetched.length).toBe(n1 + 1);
    expect(idx.treeSha).toBe("tree2");
    expect(idx.notes.some((n) => n.path === "Note/Nuova.md")).toBe(true);
    // without cache: built every time
    const before = a.state.fetched.length;
    await buildIndex(a.client, cfg);
    expect(a.state.fetched.length).toBe(before + 5);
  });

  it("ignores a corrupt cache entry and limits concurrency", async () => {
    const cache = new FakeCache();
    cache.store.set("vault-index:v3:tree1", "{not json");
    const many: Record<string, string> = {};
    for (let i = 0; i < 30; i++) many[`Note/n${i}.md`] = `nota ${i}`;
    const { client, state } = fakeClient(many);
    const idx = await buildIndex(client, cfg, cache);
    expect(idx.notes).toHaveLength(30);
    expect(state.maxActive).toBeLessThanOrEqual(6);
    expect(JSON.parse(cache.store.get("vault-index:v3:tree1")!).notes).toHaveLength(30);
  });

  it("fills the cache in batches and never serves a partial index", async () => {
    const cache = new FakeCache();
    const many: Record<string, string> = {};
    const total = FETCH_BUDGET * 2 + 5;
    for (let i = 0; i < total; i++) many[`Note/n${i}.md`] = `nota numero ${i}`;
    const { client, state } = fakeClient(many);
    for (let round = 1; round <= 2; round++) {
      await expect(buildIndex(client, cfg, cache)).rejects.toBeInstanceOf(IndexBuildingError);
      expect(state.fetched).toHaveLength(FETCH_BUDGET * round);
    }
    const idx = await buildIndex(client, cfg, cache);
    expect(idx.notes).toHaveLength(total);
    expect(idx.complete).toBe(true);
    expect(state.fetched).toHaveLength(total); // ogni nota letta una sola volta
    await buildIndex(client, cfg, cache);
    expect(state.fetched).toHaveLength(total); // poi dalla cache
  });

  it("rereads only changed notes after an edit and drops deleted ones", async () => {
    const cache = new FakeCache();
    const a = fakeClient(FILES, "tree1");
    await buildIndex(a.client, cfg, cache);
    const n1 = a.state.fetched.length;
    const { "Note/Viaggio.md": _gone, ...rest } = FILES;
    a.state.treeSha = "tree2";
    a.state.files = { ...rest, "Note/Cucina.md": "# Cucina\nNuova ricetta: tiramisù" };
    const idx = await buildIndex(a.client, cfg, cache);
    expect(a.state.fetched.length).toBe(n1 + 1);
    expect(idx.notes.some((n) => n.path === "Note/Viaggio.md")).toBe(false);
    expect(idx.notes.find((n) => n.path === "Note/Cucina.md")!.body).toContain("tiramisù");
  });

  it("does not reuse cached notes when the reserved set changes (filter fingerprint)", async () => {
    const cache = new FakeCache();
    const files = { "Note/A.md": "vedi [[Salute/Esami/Sangue]] qui", "Salute/Esami/Sangue.md": "r" };
    const a = fakeClient(files, "tree1");
    await buildIndex(a.client, cfg, cache);
    const n1 = a.state.fetched.length;
    a.state.treeSha = "tree2";
    a.state.files = { ...files, "Salute/Esami/Altro.md": "r2" }; // cambia l'insieme dei percorsi riservati
    await buildIndex(a.client, cfg, cache);
    expect(a.state.fetched.length).toBe(n1 + 1); // Note/A.md riletta e rifiltrata
  });

  it("ignores a cached index built with a different reserved-segment configuration", async () => {
    const cache = new FakeCache();
    const a = fakeClient(FILES, "tree1");
    await buildIndex(a.client, cfg, cache);
    const n1 = a.state.fetched.length;
    a.state.treeSha = "tree2";
    await buildIndex(a.client, { ...cfg, reservedSegments: ["salute", "logs", "extra"] }, cache);
    expect(a.state.fetched.length).toBeGreaterThan(n1);
  });

  it("throws instead of indexing part of an oversized vault", async () => {
    const many: Record<string, string> = {};
    for (let i = 0; i < 1001; i++) many[`Note/n${i}.md`] = "x";
    const { client, state } = fakeClient(many);
    await expect(buildIndex(client, cfg)).rejects.toThrow(/too many notes/i);
    expect(state.fetched).toHaveLength(0);
  });
});

describe("search recall", () => {
  const sample = async () => buildIndex(fakeClient(FILES).client, cfg);

  it("finds each sample note by a content, title or frontmatter query", async () => {
    const idx = await sample();
    const top = (q: string) => search(idx, q)[0]?.path;
    expect(top("carbonara")).toBe("Note/Cucina.md");
    expect(top("ricette")).toBe("Note/Cucina.md"); // title/frontmatter
    expect(top("PERU")).toBe("Note/Viaggio.md"); // case and accents
    expect(top("perù machu")).toBe("Note/Viaggio.md");
    expect(top("budget trimestre")).toBe("Note/Riunione.md");
    expect(top("obsidian")).toBe("Progetti/Brain.md");
    expect(top("cibo")).toBe("Note/Cucina.md"); // tag in frontmatter
  });

  it("weights titles above body mentions, respects limit, handles empty query", async () => {
    const files = {
      "A/Body.md": "# Altro\nparla di tennis tennis tennis tennis",
      "A/Tennis.md": "# Tennis\nbreve",
    };
    const idx = await buildIndex(fakeClient(files).client, cfg);
    expect(search(idx, "tennis").map((h) => h.path)).toEqual(["A/Tennis.md", "A/Body.md"]);
    expect(search(idx, "tennis", 1)).toHaveLength(1);
    expect(search(idx, "   ")).toEqual([]);
    expect(search(idx, "inesistente")).toEqual([]);
    expect(search(idx, "tennis")[0].title).toBe("Tennis");
  });
});

describe("review fixes (reserved leakage)", () => {
  const FILES2: Record<string, string> = {
    "index.md": [
      "# Indice",
      "- [[Salute/Esami/Sangue]] - colesterolo alto e terapia",
      "- [[Sangue]] - esami del sangue per nome semplice",
      "- [[Esami/Sangue]] - percorso parziale",
      "- [Referto](Salute/Esami/Sangue.md) - referto markdown",
      "- [Referto](<Esami/Sangue.md>) - referto parziale",
      "- [Referto](Esami/Sangue%2Emd) - codificato",
      "- [[Note/Cucina]] - ricette",
    ].join("\n"),
    "Note/Cucina.md": "# Cucina\nVedi [referto](Salute/Esami/Sangue.md) e [[Esami/Sangue]] e [[Sangue|x]] e [[Note/Viaggio]] e [ok](Note/Viaggio.md) e [sito](https://example.com/a).",
    "Note/Viaggio.md": "# Viaggio\nPerù.",
    "Salute/Esami/Sangue.md": "# Sangue\ncolesterolo segreto",
  };

  it("drops index.md lines pointing to reserved notes before indexing (description not searchable)", async () => {
    const idx = await buildIndex(fakeClient(FILES2).client, cfg);
    expect(search(idx, "colesterolo")).toEqual([]);
    expect(search(idx, "terapia")).toEqual([]);
    expect(search(idx, "referto")).toEqual([]);
    const index = idx.notes.find((n) => n.path === "index.md")!;
    expect(index.body.split("\n").filter((l) => l.startsWith("-"))).toEqual(["- [[Note/Cucina]] - ricette"]);
  });

  it("filterIndexNote handles bare names, partial paths and Markdown links", () => {
    const m = ReservedMatcher.from(cfg.reservedSegments, ["Salute/Esami/Sangue.md"]);
    const text = FILES2["index.md"];
    const out = filterIndexNote(text, cfg.reservedSegments, m).split("\n");
    expect(out).toEqual(["# Indice", "- [[Note/Cucina]] - ricette"]);
    // two-argument form still works (segments only)
    const two = filterIndexNote(text, cfg.reservedSegments).split("\n");
    expect(two).toContain("- [[Sangue]] - esami del sangue per nome semplice");
    expect(two.some((l) => l.includes("Salute/Esami"))).toBe(false);
    expect(filterIndexNote("- [r](Logs/a.md) x\n- [r](Note/a.md) y\n- [w](https://e.com) z", cfg.reservedSegments)).toBe(
      "- [r](Note/a.md) y\n- [w](https://e.com) z",
    );
  });

  it("snippets hide partial-path, bare-name and Markdown links to reserved notes but keep allowed ones", async () => {
    const idx = await buildIndex(fakeClient(FILES2).client, cfg);
    const [hit] = search(idx, "cucina vedi");
    expect(hit.path).toBe("Note/Cucina.md");
    expect(hit.snippet).not.toMatch(/Sangue|Salute|Esami/);
    expect(hit.snippet).toContain("[[Note/Viaggio]]");
    expect(hit.snippet).toContain("[ok](Note/Viaggio.md)");
    expect(hit.snippet).toContain("https://example.com/a");
  });

  it("keeps no reserved string in clear in the index or in the cached value", async () => {
    const cache = new FakeCache();
    const idx = await buildIndex(fakeClient(FILES2).client, cfg, cache);
    const serialized = [JSON.stringify(idx), ...cache.store.values()].join("\n").toLowerCase();
    for (const word of ["salute", "esami", "sangue", "logs", "privato", "colesterolo"]) {
      expect(serialized).not.toContain(word);
    }
  });

  it("discards a cache entry holding a reserved note or malformed notes, without crashing", async () => {
    const cache = new FakeCache();
    const a = fakeClient(FILES2);
    await buildIndex(a.client, cfg, cache);
    const key = "vault-index:v3:tree1";
    const good = JSON.parse(cache.store.get(key)!);
    const readableCount = a.state.fetched.length;

    for (const notes of [
      [...good.notes, { path: "Salute/X.md", title: "x", frontmatter: "", body: "colesterolo" }],
      [null],
      [{ path: 1 }],
    ]) {
      cache.store.set(key, JSON.stringify({ ...good, notes }));
      const before = a.state.fetched.length;
      const idx = await buildIndex(a.client, cfg, cache);
      expect(a.state.fetched.length).toBe(before + readableCount); // rebuilt
      expect(idx.notes.some((n) => /^salute/i.test(n.path))).toBe(false);
    }
    // search itself tolerates a tampered index
    const tampered = { ...good, notes: [null, ...good.notes] } as unknown as VaultIndex;
    expect(() => search(tampered, "cucina")).not.toThrow();
  });
});

describe("review fixes round 2", () => {
  const RESERVED = ["Salute/Esami/Sangue.md", "Salute/Esami/Analisi (1).md", "Privato/2026-01-01.md"];
  const m = ReservedMatcher.from(cfg.reservedSegments, RESERVED);
  const filt = (lines: string[]) => filterIndexNote(lines.join("\n"), cfg.reservedSegments, m);

  it("a: Markdown destinations with parentheses (<...> and balanced)", () => {
    expect(filt(["- [r](<Esami/Analisi (1).md>) x", "- [r](Esami/Analisi%20(1).md) y", "- [r](Esami/Analisi (1).md) z", "- [ok](Note/Altro_(2).md) k"])).toBe(
      "- [ok](Note/Altro_(2).md) k",
    );
  });

  it("b: obsidian:// URIs (file=, path=, double encoding, legacy form)", () => {
    const out = filt([
      "- [x](obsidian://open?vault=V&file=Salute%2FEsami%2FSangue) 1",
      "- [x](obsidian://open?vault=V&file=Salute%252FEsami%252FSangue) 2",
      "- [x](obsidian://open?vault=V&path=Esami%2FSangue.md) 3",
      "- [x](obsidian://vault/V/Salute/Esami/Sangue) 4",
      "- [x](obsidian://open?vault=V&file=Note%2FViaggio) 5",
      "- [x](obsidian://open?vault=V) 6",
    ]);
    expect(out.split("\n")).toEqual(["- [x](obsidian://open?vault=V&file=Note%2FViaggio) 5", "- [x](obsidian://open?vault=V) 6"]);
  });

  it("c: reference-style definitions, with and without <>", () => {
    expect(filt(["[ref]: Esami/Sangue.md", "[ref2]: <Esami/Analisi (1).md> \"t\"", "[ok]: Note/Viaggio.md", "Testo"])).toBe("[ok]: Note/Viaggio.md\nTesto");
  });

  it("d: href/src attributes in inline HTML", () => {
    expect(filt(['<a href="Esami/Sangue.md">x</a>', "<img src='Salute/Esami/Sangue.md'>", "<a href=Esami/Sangue.md>x</a>", '<a href="Note/Viaggio.md">ok</a>'])).toBe(
      '<a href="Note/Viaggio.md">ok</a>',
    );
  });

  it("e: allowed notes sharing a base name or tail with reserved ones are kept", () => {
    const text = ["- [[Note/Sangue]] - ok", "- [[Lavoro/2026-01-01]] - ok", "- [[Sangue]] - no", "- [[Esami/Sangue]] - no", "- [[Privato/2026-01-01]] - no"];
    expect(filt(text).split("\n")).toEqual(["- [[Note/Sangue]] - ok", "- [[Lavoro/2026-01-01]] - ok"]);
  });

  it("end to end: none of the variants is searchable, allowed links survive, nothing reserved in clear", async () => {
    const files: Record<string, string> = {
      "index.md": [
        "- [[Note/Sangue]] - esame ordinario",
        "- [[Lavoro/2026-01-01]] - riunione",
        "- [r](<Esami/Analisi (1).md>) - analisi segreta",
        "- [x](obsidian://open?vault=V&file=Salute%2FEsami%2FSangue) - sangue segreto",
        "[ref]: Esami/Sangue.md",
      ].join("\n"),
      "Note/Cucina.md": "# Cucina\nVedi [r](Esami/Analisi%20(1).md) e [x](obsidian://open?file=Esami%2FSangue) e <a href=\"Esami/Sangue.md\">h</a> e [[Note/Sangue]].",
      "Note/Sangue.md": "# Sangue ordinario\nnota permessa",
      "Lavoro/2026-01-01.md": "# Lavoro\nnota permessa",
      "Salute/Esami/Sangue.md": "riservata",
      "Salute/Esami/Analisi (1).md": "riservata",
      "Privato/2026-01-01.md": "riservata",
    };
    const cache = new FakeCache();
    const idx = await buildIndex(fakeClient(files).client, cfg, cache);
    const index = idx.notes.find((n) => n.path === "index.md")!;
    expect(index.body.split("\n")).toEqual(["- [[Note/Sangue]] - esame ordinario", "- [[Lavoro/2026-01-01]] - riunione"]);
    for (const q of ["analisi", "segreta", "cucina"]) {
      for (const h of search(idx, q)) expect(h.snippet).not.toMatch(/Esami|Salute|Analisi \(1|obsidian|Sangue\.md/);
    }
    const cuc = search(idx, "cucina vedi")[0];
    expect(cuc.snippet).toContain("[[Note/Sangue]]");
    const serialized = (JSON.stringify(idx) + [...cache.store.values()].join()).toLowerCase();
    for (const w of ["salute", "esami", "privato", "analisi (1)", "segreta"]) expect(serialized).not.toContain(w);
  });
});

describe("review fixes round 3 (line-level defence)", () => {
  const VARIANTS = [
    "[r](", "Esami/Sangue.md)",
    "[r](", "<Esami/Analisi (1).md>)",
    "<obsidian://open?vault=V&file=Esami%2FSangue>",
    "- [ref]: Esami/Sangue.md",
    "> [ref]: Esami/Sangue.md",
    "[ref]:", "  Esami/Sangue.md",
    '<a href="Esami&#47;Sangue.md">x</a>',
    '<a href="Esami/Sangue&period;md">x</a>',
    '<a href="Salute&sol;Esami&sol;Sangue.md">x</a>',
    "[x](obsidian://open?%66ile=Esami%2FSangue)",
    '<object data="Esami/Sangue.md"></object>',
    "[x](Salute\\Esami\\Sangue.md)",
  ];
  const ALLOWED = ["- [[Note/Sangue]] - ok", "[ok](Note/Sangue.md)", "Sito https://example.com/x(1)", "parola Sangue semplice", "Catalogs/x e c'è l'a/b"];
  const files = (): Record<string, string> => ({
    "index.md": ["# Indice", ...VARIANTS, ...ALLOWED].join("\n"),
    "Note/Cucina.md": ["# Cucina", "vedi qui", ...VARIANTS, ...ALLOWED].join("\n"),
    "Note/Sangue.md": "# Sangue\nnota permessa",
    "Salute/Esami/Sangue.md": "riservata",
    "Salute/Esami/Analisi (1).md": "riservata",
  });

  it("drops lines that still carry a reserved path in any syntax variant, in index.md and in ordinary notes", async () => {
    const cache = new FakeCache();
    const idx = await buildIndex(fakeClient(files()).client, cfg, cache);
    for (const path of ["index.md", "Note/Cucina.md"]) {
      const body = idx.notes.find((n) => n.path === path)!.body;
      expect(body).not.toMatch(/esami|salute|analisi \(1|obsidian:/i);
      for (const allowed of ALLOWED) expect(body.split("\n")).toContain(allowed);
    }
    for (const q of ["esami", "salute", "analisi", "cucina vedi"]) {
      for (const h of search(idx, q)) expect(h.snippet).not.toMatch(/esami|salute|analisi \(1|obsidian:/i);
    }
    const serialized = (JSON.stringify(idx) + [...cache.store.values()].join()).toLowerCase();
    for (const w of ["salute", "esami", "analisi (1)"]) expect(serialized).not.toContain(w);
  });

  it("leaves ordinary lines without reserved paths untouched", async () => {
    const lines = ["# T", "Vedi [[Note/Sangue]] e [ok](Note/Sangue.md) e https://example.com/x(1) e a/b/c", "&amp; &lt;b&gt; 100% ok", "catalogs/ e Esami senza slash"];
    const idx = await buildIndex(fakeClient({ "Note/A.md": lines.join("\n"), "Note/Sangue.md": "x", "Salute/Esami/Sangue.md": "r" }).client, cfg);
    expect(idx.notes.find((n) => n.path === "Note/A.md")!.body).toBe(lines.join("\n"));
  });

  it("is linear on pathological lines (80000 x '](' + ' (')", async () => {
    const line = "]( (".repeat(80000);
    const start = Date.now();
    const idx = await buildIndex(fakeClient({ "Note/Big.md": line + "\nfine", "Salute/Esami/Sangue.md": "r" }).client, cfg);
    expect(Date.now() - start).toBeLessThan(500);
    expect(idx.notes[0].body.endsWith("fine")).toBe(true);
    const unclosed = "[[".repeat(40000);
    const t2 = Date.now();
    await buildIndex(fakeClient({ "Note/Big2.md": unclosed }).client, cfg);
    expect(Date.now() - t2).toBeLessThan(500);
  });
});

describe("review fixes round 4 (numeric entities with leading zeros)", () => {
  const Z40 = "0".repeat(40);
  const VARIANTS = [
    '<a href="Esami&#00000000047;Sangue.md">x</a>',
    '<a href="Esami&#x0000000002F;Sangue.md">x</a>',
    `<a href="Esami&#${Z40}47;Sangue.md">x</a>`,
    `<a href="Esami&#x${Z40}2f;Sangue.md">x</a>`,
    "testo Esami&#00000000047;Sangue.md",
    "testo Esami&#x0000000002F;Sangue.md",
    `testo Esami&#${Z40}47;Sangue.md`,
  ];
  const ALLOWED = ["- [[Note/Sangue]] - ok", "numero &#99999999999; fuori range"];
  const files = (): Record<string, string> => ({
    "index.md": ["# Indice", ...VARIANTS, ...ALLOWED].join("\n"),
    "Note/Cucina.md": ["# Cucina", "vedi qui", ...VARIANTS, ...ALLOWED].join("\n"),
    "Note/Sangue.md": "# Sangue\nnota permessa",
    "Salute/Esami/Sangue.md": "riservata",
  });

  it("drops lines whose reserved path is hidden behind zero-padded decimal/hex entities", async () => {
    const idx = await buildIndex(fakeClient(files()).client, cfg, new FakeCache());
    for (const path of ["index.md", "Note/Cucina.md"]) {
      const body = idx.notes.find((n) => n.path === path)!.body;
      expect(body).not.toMatch(/esami/i);
      for (const allowed of ALLOWED) expect(body.split("\n")).toContain(allowed);
    }
    for (const q of ["esami", "sangue", "testo", "cucina vedi", "indice"]) {
      for (const h of search(idx, q)) expect(h.snippet).not.toMatch(/esami/i);
    }
  });

  it("does not throw on over-range numeric entities", async () => {
    const text = "a &#99999999999; b &#x110000; c &#xFFFFFFFFFFFF; d/e";
    await expect(buildIndex(fakeClient({ "Note/A.md": text, "Salute/Esami/Sangue.md": "r" }).client, cfg)).resolves.toBeDefined();
  });

  it("is linear on 100000 repetitions of '&#0'", async () => {
    const line = "/" + "&#0".repeat(100000) + " &#x" + "0".repeat(100000);
    const start = Date.now();
    const idx = await buildIndex(fakeClient({ "Note/Big.md": line + "\nfine", "Salute/Esami/Sangue.md": "r" }).client, cfg);
    expect(Date.now() - start).toBeLessThan(500);
    expect(idx.notes[0].body.endsWith("fine")).toBe(true);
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

describe("buildIndex reads pinned content", () => {
  it("indexes the content of the resolved commit, not a stale branch read", async () => {
    const { client, refs } = pinnedClient({ "Note/A.md": "# A\ncontenuto nuovo" }, { "Note/A.md": "# A\ncontenuto vecchio" });
    const idx = await buildIndex(client, cfg);
    expect(search(idx, "nuovo").map((h) => h.path)).toEqual(["Note/A.md"]);
    expect(search(idx, "vecchio")).toEqual([]);
    expect(refs).toEqual(["c9"]);
  });
});
