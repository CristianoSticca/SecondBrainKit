import { describe, expect, it } from "vitest";
import { assertReadable, isReserved, normalizePath, ReservedPathError } from "../src/policy";

const SEGS = ["health", "salute", "private", "privato", "journal", "diario"];

describe("normalizePath", () => {
  it("resolves . and .. segments", () => {
    expect(normalizePath("wiki/./entities/../concepts/x.md")).toBe("wiki/concepts/x.md");
  });
  it("decodes percent-encoding, including double encoding", () => {
    expect(normalizePath("wiki%2Fx.md")).toBe("wiki/x.md");
    expect(normalizePath("wiki/%252e%252e/health/x.md")).toBe("health/x.md");
  });
  it("converts backslashes", () => {
    expect(normalizePath("wiki\\entities\\x.md")).toBe("wiki/entities/x.md");
  });
  it("normalizes to NFC", () => {
    expect(normalizePath("wiki/Sàlute.md")).toBe("wiki/Sàlute.md");
  });
  it("rejects null bytes, raw and encoded", () => {
    expect(() => normalizePath("wiki/a\0b.md")).toThrow();
    expect(() => normalizePath("wiki/a%00b.md")).toThrow();
  });
  it("rejects control characters", () => {
    expect(() => normalizePath("wiki/a\nb.md")).toThrow();
  });
  it("rejects absolute paths", () => {
    expect(() => normalizePath("/etc/passwd")).toThrow();
    expect(() => normalizePath("%2Fetc/passwd")).toThrow();
    expect(() => normalizePath("\\wiki\\x.md")).toThrow();
  });
  it("rejects traversal above the root", () => {
    expect(() => normalizePath("../x.md")).toThrow();
    expect(() => normalizePath("wiki/../../x.md")).toThrow();
    expect(() => normalizePath("%2e%2e/x.md")).toThrow();
  });
  it("rejects malformed percent-encoding", () => {
    expect(() => normalizePath("wiki/%zz.md")).toThrow();
  });
});

describe("normalizePath URL-significant and oversized input", () => {
  it("rejects ? in a segment", () => {
    expect(() => normalizePath("health?/x.md")).toThrow();
    expect(() => normalizePath("health%3F/x.md")).toThrow();
    expect(() => assertReadable("health?/x.md", SEGS)).toThrow(ReservedPathError);
  });
  it("rejects # in a segment", () => {
    expect(() => normalizePath("health#/x.md")).toThrow();
    expect(() => normalizePath("health%23/x.md")).toThrow();
    expect(() => assertReadable("health#/x.md", SEGS)).toThrow(ReservedPathError);
  });
  it("rejects other characters invalid in a path", () => {
    for (const c of ["*", '"', "<", ">", "|", "\u2028"]) {
      expect(() => normalizePath(`wiki/a${c}b.md`)).toThrow();
    }
  });
  it("rejects over-long paths and segments", () => {
    expect(() => normalizePath("a/".repeat(600))).toThrow();
    expect(() => normalizePath("a".repeat(256))).toThrow();
    expect(normalizePath("a".repeat(255))).toBe("a".repeat(255));
  });
  it("rejects a 50000-dot segment quickly", () => {
    const start = performance.now();
    expect(isReserved("wiki/" + ".".repeat(50000) + "a", SEGS)).toBe(true);
    expect(() => normalizePath("wiki/" + ".".repeat(50000) + "a")).toThrow();
    expect(performance.now() - start).toBeLessThan(200);
  });
});

describe("isReserved", () => {
  it("blocks wiki/../Health/x.md", () => {
    expect(isReserved("wiki/../Health/x.md", SEGS)).toBe(true);
  });
  it("blocks HEALTH/x.md and Salute/x.md", () => {
    expect(isReserved("HEALTH/x.md", SEGS)).toBe(true);
    expect(isReserved("Salute/x.md", SEGS)).toBe(true);
  });
  it("blocks %2e%2e/health/x.md", () => {
    expect(isReserved("%2e%2e/health/x.md", SEGS)).toBe(true);
  });
  it("blocks a decomposed-accent Sàlute dir", () => {
    expect(isReserved("wiki/Sàlute/x.md", SEGS)).toBe(true);
    expect(isReserved("wiki/Sàlute/x.md", ["salute"])).toBe(true);
  });
  it("allows wiki/entities/Marco.md", () => {
    expect(isReserved("wiki/entities/Marco.md", SEGS)).toBe(false);
  });
  it("blocks .obsidian/app.json", () => {
    expect(isReserved(".obsidian/app.json", SEGS)).toBe(true);
  });
  it("blocks .git and .obsidian even with an empty segment list", () => {
    expect(isReserved(".git/config", [])).toBe(true);
    expect(isReserved(".Obsidian/app.json", [])).toBe(true);
    expect(isReserved("wiki/entities/x.md", [])).toBe(false);
  });
  it("blocks nested reserved dirs", () => {
    expect(isReserved("wiki/areas/Private/x.md", SEGS)).toBe(true);
    expect(isReserved("wiki/diario/2026/x.md", SEGS)).toBe(true);
  });
  it("blocks double-encoded and encoded-slash forms", () => {
    expect(isReserved("wiki/%252e%252e/health/x.md", SEGS)).toBe(true);
    expect(isReserved("wiki%2Fhealth%2Fx.md", SEGS)).toBe(true);
    expect(isReserved("wiki/%2568ealth/x.md", SEGS)).toBe(true);
    expect(isReserved("wiki/%48ealth/x.md", SEGS)).toBe(true);
  });
  it("blocks backslash forms", () => {
    expect(isReserved("wiki\\health\\x.md", SEGS)).toBe(true);
    expect(isReserved("wiki/..\\health/x.md", SEGS)).toBe(true);
    expect(isReserved("wiki%5Chealth%5Cx.md", SEGS)).toBe(true);
  });
  it("blocks trailing dots and spaces on segments", () => {
    expect(isReserved("wiki/health./x.md", SEGS)).toBe(true);
    expect(isReserved("wiki/health /x.md", SEGS)).toBe(true);
    expect(isReserved("wiki/health.. ./x.md", SEGS)).toBe(true);
    expect(isReserved("wiki/.git./x.md", SEGS)).toBe(true);
  });
  it("blocks leading-space and zero-width variants", () => {
    expect(isReserved("wiki/ health/x.md", SEGS)).toBe(true);
    expect(isReserved("wiki/he​alth/x.md", SEGS)).toBe(true);
  });
  it("blocks fullwidth compatibility forms", () => {
    expect(isReserved("wiki/ｈealth/x.md", SEGS)).toBe(true);
  });
  it("blocks accented forms of ASCII segments", () => {
    expect(isReserved("wiki/Héalth/x.md", SEGS)).toBe(true);
    expect(isReserved("wiki/Privàto/x.md", SEGS)).toBe(true);
  });
  it("blocks a reserved name as the final segment (extensionless file)", () => {
    expect(isReserved("wiki/health", SEGS)).toBe(true);
  });
  it("matches configured segments case- and accent-insensitively", () => {
    expect(isReserved("wiki/salute/x.md", ["SÀLUTE"])).toBe(true);
  });
  it("does not block names that merely contain a reserved word", () => {
    expect(isReserved("wiki/entities/Healthcare.md", SEGS)).toBe(false);
    expect(isReserved("wiki/entities/health.md", SEGS)).toBe(false);
    expect(isReserved("wiki/.github/x.md", SEGS)).toBe(false);
  });
  it("fails closed on invalid paths", () => {
    expect(isReserved("../x.md", SEGS)).toBe(true);
    expect(isReserved("/wiki/x.md", SEGS)).toBe(true);
    expect(isReserved("wiki/a\0.md", SEGS)).toBe(true);
    expect(isReserved("wiki/%zz.md", SEGS)).toBe(true);
  });
});

describe("assertReadable", () => {
  it("returns the normalized path when allowed", () => {
    expect(assertReadable("wiki/./entities/Marco.md", SEGS)).toBe("wiki/entities/Marco.md");
  });
  it("throws ReservedPathError for reserved paths", () => {
    expect(() => assertReadable("wiki/Health/x.md", SEGS)).toThrow(ReservedPathError);
    expect(() => assertReadable(".git/HEAD", SEGS)).toThrow(ReservedPathError);
  });
  it("throws ReservedPathError for invalid paths (fail closed)", () => {
    expect(() => assertReadable("../x.md", SEGS)).toThrow(ReservedPathError);
    expect(() => assertReadable("wiki/a\0.md", SEGS)).toThrow(ReservedPathError);
  });
});
