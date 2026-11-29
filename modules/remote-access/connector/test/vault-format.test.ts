import { describe, expect, it } from "vitest";
import { appendLogLine, buildFrontmatter, insertIndexLine, rome } from "../src/vault-format";

describe("rome", () => {
  it("formats winter time (CET, UTC+1)", () => {
    expect(rome(new Date("2026-01-15T10:05:00Z"))).toEqual({ date: "2026-01-15", time: "11:05" });
  });
  it("formats summer time (CEST, UTC+2)", () => {
    expect(rome(new Date("2026-07-15T10:05:00Z"))).toEqual({ date: "2026-07-15", time: "12:05" });
  });
  it("rolls the date over at Rome midnight, not UTC midnight", () => {
    expect(rome(new Date("2026-01-15T22:59:00Z"))).toEqual({ date: "2026-01-15", time: "23:59" });
    expect(rome(new Date("2026-01-15T23:00:00Z"))).toEqual({ date: "2026-01-16", time: "00:00" });
    expect(rome(new Date("2026-07-15T22:00:00Z"))).toEqual({ date: "2026-07-16", time: "00:00" });
  });
  it("handles DST boundaries", () => {
    // 2026-03-29: 02:00 CET -> 03:00 CEST (01:00Z)
    expect(rome(new Date("2026-03-29T00:59:00Z"))).toEqual({ date: "2026-03-29", time: "01:59" });
    expect(rome(new Date("2026-03-29T01:00:00Z"))).toEqual({ date: "2026-03-29", time: "03:00" });
    // 2026-10-25: 03:00 CEST -> 02:00 CET (01:00Z)
    expect(rome(new Date("2026-10-25T00:59:00Z"))).toEqual({ date: "2026-10-25", time: "02:59" });
    expect(rome(new Date("2026-10-25T01:00:00Z"))).toEqual({ date: "2026-10-25", time: "02:00" });
  });
});

describe("buildFrontmatter", () => {
  it("starts with frontmatter then '## For future agent' and the summary", () => {
    const out = buildFrontmatter({ type: "idea", tags: ["a", "b"], summary: "Riassunto.", today: "2026-11-03" });
    expect(out).toBe(
      '---\ntype: "idea"\ndate: 2026-11-03\ntags:\n  - "a"\n  - "b"\nai-first: true\n---\n\n## For future agent\nRiassunto.\n',
    );
  });
  it("supports empty tags", () => {
    expect(buildFrontmatter({ type: "note", tags: [], summary: "x", today: "2026-11-03" })).toContain("tags: []\n");
  });
  it("cannot be broken out of by YAML-significant characters", () => {
    const out = buildFrontmatter({
      type: 'note"\nevil: true',
      tags: ["x: y", "#c", 'q"\n---\nadmin: 1', " k: v", "a\\"],
      summary: "s",
      today: "2026-11-03",
    });
    const fm = out.split("\n---\n")[0];
    expect(fm.split("\n").filter((l) => /^[A-Za-z-]+:/.test(l)).map((l) => l.split(":")[0])).toEqual([
      "type",
      "date",
      "tags",
      "ai-first",
    ]);
    expect(out.split("\n").filter((l) => l === "---")).toHaveLength(2);
    expect(out).not.toContain(" ");
    expect(out).toContain('"note\\"\\nevil: true"');
  });
  it("rejects a malformed date", () => {
    expect(() => buildFrontmatter({ type: "n", tags: [], summary: "s", today: "3/11/2026" })).toThrow();
  });
});

describe("insertIndexLine", () => {
  const INDEX = "# Index\n\n## wiki/a\n- [[wiki/a/One]] - one\n\n## wiki/b\n- [[wiki/b/Two]] - two\n\n## raw\n_(none)_\n";
  it("inserts at the end of the section, before the next heading, touching nothing else", () => {
    const out = insertIndexLine(INDEX, "wiki/a", "- [[wiki/a/New]] - new");
    expect(out).toBe(
      "# Index\n\n## wiki/a\n- [[wiki/a/One]] - one\n- [[wiki/a/New]] - new\n\n## wiki/b\n- [[wiki/b/Two]] - two\n\n## raw\n_(none)_\n",
    );
  });
  it("matches a heading with a trailing slash", () => {
    const out = insertIndexLine("## Inbox/\n_(x)_\n\n- [[Inbox/A]] - a\n", "Inbox", "- [[Inbox/B]] - b");
    expect(out).toBe("## Inbox/\n_(x)_\n\n- [[Inbox/A]] - a\n- [[Inbox/B]] - b\n");
  });
  it("creates the section at the end when missing", () => {
    expect(insertIndexLine(INDEX, "wiki/new", "- [[wiki/new/X]] - x")).toBe(INDEX + "\n## wiki/new\n- [[wiki/new/X]] - x\n");
    expect(insertIndexLine("# T", "s", "- [[s/X]] - x")).toBe("# T\n\n## s\n- [[s/X]] - x\n");
  });
  it("is idempotent", () => {
    const once = insertIndexLine(INDEX, "wiki/a", "- [[wiki/a/New]] - new");
    expect(insertIndexLine(once, "wiki/a", "- [[wiki/a/New]] - new")).toBe(once);
    expect(insertIndexLine(once, "wiki/a", "- [[wiki/a/New]] - different text")).toBe(once);
  });
  it("keeps CRLF line endings", () => {
    const crlf = INDEX.replace(/\n/g, "\r\n");
    const out = insertIndexLine(crlf, "wiki/a", "- [[wiki/a/New]] - new");
    expect(out.replace(/\r\n/g, "")).not.toMatch(/[\r\n]/);
    expect(out.replace(/\r\n/g, "\n")).toBe(insertIndexLine(INDEX, "wiki/a", "- [[wiki/a/New]] - new"));
  });
  it("handles a section that ends the file without final newline", () => {
    expect(insertIndexLine("## a\n- [[a/X]] - x", "a", "- [[a/Y]] - y")).toBe("## a\n- [[a/X]] - x\n- [[a/Y]] - y");
  });
  it("refuses multi-line input", () => {
    expect(() => insertIndexLine(INDEX, "wiki/a", "- [[x]] - a\n## evil")).toThrow();
    expect(() => insertIndexLine(INDEX, "a\n## evil", "- [[x]] - a")).toThrow();
  });
});

describe("appendLogLine", () => {
  it("appends after a blank line and keeps existing text", () => {
    expect(appendLogLine("# D\n\n**08:00** - a\n", "**09:00** - b")).toBe("# D\n\n**08:00** - a\n\n**09:00** - b\n");
  });
  it("adds a missing final newline and keeps CRLF", () => {
    expect(appendLogLine("# D\r\n\r\n**08:00** - a", "**09:00** - b")).toBe("# D\r\n\r\n**08:00** - a\r\n\r\n**09:00** - b\r\n");
  });
  it("does not double the blank line", () => {
    expect(appendLogLine("# D\n\n", "x")).toBe("# D\n\nx\n");
  });
  it("produces a minimal file from an empty log", () => {
    expect(appendLogLine("", "**09:00** - b")).toBe("**09:00** - b\n");
  });
  it("refuses multi-line input", () => {
    expect(() => appendLogLine("", "a\nb")).toThrow();
  });
});
