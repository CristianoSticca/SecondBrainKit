import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config";
import type { Env } from "../src/config";

const base = {
  GITHUB_REPO: "owner/repo",
  ALLOWED_GITHUB_LOGIN: "someone",
  ALLOWED_GITHUB_ID: "123456",
  GITHUB_TOKEN: "test-token",
} as unknown as Env;

describe("loadConfig", () => {
  it("throws when ALLOWED_GITHUB_LOGIN is missing", () => {
    const env = { ...base, ALLOWED_GITHUB_LOGIN: undefined } as unknown as Env;
    expect(() => loadConfig(env)).toThrow(/ALLOWED_GITHUB_LOGIN/);
  });

  it("throws when GITHUB_REPO or GITHUB_TOKEN is missing", () => {
    expect(() => loadConfig({ ...base, GITHUB_REPO: "" } as Env)).toThrow(/GITHUB_REPO/);
    expect(() => loadConfig({ ...base, GITHUB_TOKEN: "" } as Env)).toThrow(/GITHUB_TOKEN/);
  });

  it("defaults branch to main and splits RESERVED_SEGMENTS on commas, lowercased", () => {
    const env = { ...base, RESERVED_SEGMENTS: "Health, Private" } as Env;
    const cfg = loadConfig(env);
    expect(cfg.branch).toBe("main");
    expect(cfg.reservedSegments).toEqual(["health", "private"]);
    expect(cfg.repo).toBe("owner/repo");
    expect(cfg.allowedLogin).toBe("someone");
  });

  it("uses GITHUB_BRANCH and INSTRUCTIONS_PATH when set", () => {
    const cfg = loadConfig({ ...base, GITHUB_BRANCH: "dev", INSTRUCTIONS_PATH: "a/b.md" } as Env);
    expect(cfg.branch).toBe("dev");
    expect(cfg.instructionsPath).toBe("a/b.md");
  });
});

describe("ALLOWED_GITHUB_ID", () => {
  it("is required and must be a numeric GitHub user id", () => {
    expect(loadConfig(base).allowedId).toBe("123456");
    for (const bad of [undefined, "", "  ", "abc", "12a", "-1", "1.5", "1".repeat(21), "١٢٣"]) {
      expect(() => loadConfig({ ...base, ALLOWED_GITHUB_ID: bad } as unknown as Env), String(bad)).toThrow(/ALLOWED_GITHUB_ID/);
    }
  });
});
