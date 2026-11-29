// Strumenti di scrittura da remoto (handler senza dipendenze dal framework MCP).
// Solo note nuove e aggiunte datate in coda: nessuno strumento riscrive,
// sposta o cancella. Ogni salvataggio è un solo commit (nota, indice, log).

import type { Config } from "../config";
import { ConflictError, HttpError, NotAFileError, SYMLINK_MODE, type GitHubClient } from "../github";
import { assertReadable } from "../policy";
import { appendLogLine, buildFrontmatter, insertIndexLine, newLogFile, rome } from "../vault-format";

export type WriteContext = { client: GitHubClient; cfg: Config; now?: () => Date };

/** Unico punto in cui si decide dove si può scrivere da remoto. */
export const ALLOWED_WRITE_PREFIXES = ["wiki/", "Inbox/"] as const;

/** Limiti di dimensione (caratteri). */
export const MAX_SUMMARY_LENGTH = 2000;
export const MAX_BODY_LENGTH = 100000;
export const MAX_TEXT_LENGTH = 100000;
export const MAX_TYPE_LENGTH = 64;
export const MAX_TAGS = 20;
export const MAX_TAG_LENGTH = 64;
/** Lunghezza massima della descrizione nella riga d'indice. */
export const MAX_INDEX_DESCRIPTION = 120;

export const INDEX_PATH = "index.md";

export const WRITE_TOOL_DESCRIPTIONS = {
  create_note:
    "Create a NEW note in the vault (only under wiki/ or Inbox/, path ending in .md). Fails if the path already exists. Provide `type`, `tags`, a non-empty one-paragraph `summary` (stored under '## For future agent') and the `body` (without frontmatter). The note is added to index.md and the daily log in the same commit. Existing notes can never be overwritten, moved or deleted from here.",
  append_to_note:
    "Append a dated block of `text` at the end of an EXISTING note (only under wiki/ or Inbox/). Existing content is never changed. The daily log is updated in the same commit.",
} as const;

export const writeTools = ["create_note", "append_to_note"] as const;

/** Percorso non consentito alla scrittura remota (non riservato, solo non permesso). */
export class WritePathError extends Error {
  constructor(message = `Remote writes are limited to .md files under ${ALLOWED_WRITE_PREFIXES.join(" or ")}`) {
    super(message);
    this.name = "WritePathError";
  }
}

export class WriteInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WriteInputError";
  }
}

/** Forma di confronto come nella policy: senza accenti, invisibili, maiuscole. */
function foldSegment(segment: string): string {
  return segment
    .normalize("NFKD")
    .replace(/[\p{M}\p{Cf}]/gu, "")
    .trim()
    .toLowerCase();
}
function foldPath(path: string): string {
  return path.split("/").map(foldSegment).join("/");
}

/** Restituisce il percorso normalizzato su cui scrivere. */
function validateWritePath(path: string, cfg: Config): string {
  const normalized = assertReadable(path, cfg.reservedSegments); // ReservedPathError se riservato o non valido
  if (normalized === "") throw new WritePathError("Path must not be empty");
  const prefix = ALLOWED_WRITE_PREFIXES.find((p) => normalized.startsWith(p));
  const base = normalized.slice(normalized.lastIndexOf("/") + 1);
  if (!prefix || !normalized.endsWith(".md") || base === ".md" || /[[\]|]/.test(normalized)) {
    throw new WritePathError();
  }
  // La nota di istruzioni è la policy servita ai futuri agenti: mai scrivibile da remoto.
  let instructions: string | null = null;
  try {
    instructions = foldPath(assertReadable(cfg.instructionsPath, cfg.reservedSegments));
  } catch {
    instructions = null;
  }
  if (instructions !== null && foldPath(normalized) === instructions) throw new WritePathError();
  return normalized;
}

function requireString(value: unknown, name: string, max: number): string {
  if (typeof value !== "string") throw new WriteInputError(`${name} must be a string`);
  if (value.length > max) throw new WriteInputError(`${name} is too long (max ${max} characters)`);
  return value;
}

/** Legge `path` dal commit `ref` (la testa su cui si scrive), mai dal ramo. */
async function readOrNull(client: GitHubClient, path: string, ref: string): Promise<string | null> {
  try {
    // strict: UTF-8 fatale con BOM conservato; un file non UTF-8 non viene mai riscritto.
    return (await client.getFile(path, { strict: true, ref })).content;
  } catch (e) {
    if (e instanceof HttpError && e.status === 404) return null;
    throw e;
  }
}

/**
 * Legge dalla testa, costruisce tutte le modifiche e fa UN commit. Su
 * ConflictError rilegge e ricalcola tutto una volta; al secondo lancia.
 * Non c'è mai più di un commit per tentativo: nessuno stato parziale.
 */
async function save(
  ctx: WriteContext,
  message: string,
  build: (
    when: { date: string; time: string },
    head: { commitSha: string; treeSha: string },
  ) => Promise<{ path: string; content: string }[]>,
): Promise<string> {
  for (let attempt = 0; ; attempt++) {
    const head = await ctx.client.getHead();
    const changes = await build(rome((ctx.now ?? (() => new Date()))()), head);
    try {
      return await ctx.client.commit(changes, message, head.commitSha);
    } catch (e) {
      if (e instanceof ConflictError && attempt === 0) continue;
      throw e;
    }
  }
}

type TreeEntry = { path: string; mode?: string };

/**
 * Albero completo per i controlli di esistenza, collegamenti simbolici inclusi
 * (listTree li esclude per la lettura): un symlink non va mai trattato come assente.
 */
async function writeTree(client: GitHubClient, treeSha: string): Promise<TreeEntry[]> {
  return client.listTree(treeSha, { includeSymlinks: true });
}

/** Rifiuta un bersaglio che nell'albero è un collegamento simbolico (anche a meno delle maiuscole). */
function assertNotSymlink(tree: TreeEntry[], path: string): void {
  const wanted = foldPath(path);
  if (tree.some((e) => e.mode === SYMLINK_MODE && foldPath(e.path) === wanted)) throw new NotAFileError();
}

/** Rifiuta percorsi che collidono a meno delle maiuscole con file o cartelle esistenti. */
function assertNoCaseCollision(tree: TreeEntry[], path: string): void {
  const segments = path.split("/");
  const wanted = new Set<string>();
  for (let i = 1; i <= segments.length; i++) wanted.add(foldPath(segments.slice(0, i).join("/")));
  for (const entry of tree) {
    const parts = entry.path.split("/");
    for (let i = 1; i <= parts.length && i <= segments.length; i++) {
      const raw = parts.slice(0, i).join("/");
      if (wanted.has(foldPath(raw)) && raw !== segments.slice(0, i).join("/")) {
        throw new WriteInputError("A file or folder whose name differs only by case or accents already exists at this location");
      }
    }
  }
}

async function logChange(ctx: WriteContext, ref: string, date: string, line: string) {
  const path = `Logs/${date}.md`;
  const existing = await readOrNull(ctx.client, path, ref);
  return { path, content: appendLogLine(existing ?? newLogFile(date), line) };
}

function titleOf(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/, "");
}

function indexDescription(summary: string): string {
  const flat = summary.replace(/\s+/g, " ").trim();
  return flat.length <= MAX_INDEX_DESCRIPTION ? flat : `${flat.slice(0, MAX_INDEX_DESCRIPTION - 1).trimEnd()}…`;
}

export async function create_note(
  ctx: WriteContext,
  args: { path: string; type: string; tags: string[]; summary: string; body: string },
): Promise<{ path: string; commit: string }> {
  const path = validateWritePath(args.path, ctx.cfg);
  const type = requireString(args.type, "type", MAX_TYPE_LENGTH).trim();
  if (type === "") throw new WriteInputError("type must not be empty");
  if (!Array.isArray(args.tags) || args.tags.length > MAX_TAGS) {
    throw new WriteInputError(`tags must be an array of at most ${MAX_TAGS} strings`);
  }
  const tags = args.tags.map((t) => requireString(t, "tag", MAX_TAG_LENGTH).trim()).filter((t) => t !== "");
  const summary = requireString(args.summary, "summary", MAX_SUMMARY_LENGTH).trim();
  if (summary === "") throw new WriteInputError("summary must not be empty");
  const body = requireString(args.body, "body", MAX_BODY_LENGTH);
  if (/^[\s﻿]*---[ \t]*(\r?\n|$)/.test(body)) {
    throw new WriteInputError("body must not start with a YAML frontmatter block: it is generated from the other fields");
  }

  const dir = path.slice(0, path.lastIndexOf("/"));
  const section = dir === "Inbox" ? "Inbox/" : dir;
  const link = path.replace(/\.md$/, "");

  const commit = await save(ctx, `second-brain-remote: create ${path}`, async ({ date, time }, head) => {
    const tree = await writeTree(ctx.client, head.treeSha);
    assertNotSymlink(tree, path);
    assertNoCaseCollision(tree, path);
    if ((await readOrNull(ctx.client, path, head.commitSha)) !== null) {
      throw new WriteInputError("A note already exists at this path; creating it again is not allowed");
    }
    const index = await readOrNull(ctx.client, INDEX_PATH, head.commitSha);
    if (index === null) throw new Error("index.md not found in the vault");
    const bodyText = body.replace(/\r\n?/g, "\n").trim();
    const header = buildFrontmatter({ type, tags, summary, today: date });
    const note = bodyText === "" ? header : `${header}\n${bodyText}\n`;
    return [
      { path, content: note },
      {
        path: INDEX_PATH,
        content: insertIndexLine(index, section, `- [[${link}]] - ${indexDescription(summary)}`),
      },
      await logChange(ctx, head.commitSha, date, `**${time}** - save | ${titleOf(path)} -> [[${link}]]`),
    ];
  });
  return { path, commit };
}

export async function append_to_note(
  ctx: WriteContext,
  args: { path: string; text: string },
): Promise<{ path: string; commit: string }> {
  const path = validateWritePath(args.path, ctx.cfg);
  const text = requireString(args.text, "text", MAX_TEXT_LENGTH);
  if (text.trim() === "") throw new WriteInputError("text must not be empty");
  const link = path.replace(/\.md$/, "");

  const commit = await save(ctx, `second-brain-remote: append ${path}`, async ({ date, time }, head) => {
    assertNotSymlink(await writeTree(ctx.client, head.treeSha), path);
    const current = await readOrNull(ctx.client, path, head.commitSha);
    if (current === null) throw new WriteInputError("The note does not exist; use create_note for new notes");
    const eol = current.includes("\r\n") ? "\r\n" : "\n";
    let out = current;
    if (out !== "") out += (out.endsWith("\n") ? "" : eol) + eol;
    const block = text.replace(/\r\n?|\n/g, eol).replace(/(\r?\n)+$/, "");
    out += `**${date} ${time}** - added remotely${eol}${block}${eol}`;
    return [
      { path, content: out },
      await logChange(ctx, head.commitSha, date, `**${time}** - append | ${titleOf(path)} -> [[${link}]]`),
    ];
  });
  return { path, commit };
}
