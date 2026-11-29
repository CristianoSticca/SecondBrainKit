// Strumenti di lettura (handler senza dipendenze dal framework MCP).
// Il testo restituito da read_note e read_index passa dalla stessa ripulitura
// usata per l'indice: nulla di riservato esce dalla lettura.

import type { Config } from "../config";
import type { GitHubClient } from "../github";
import { ReservedPathError, assertReadable, isReserved } from "../policy";
import { isCatalogNote, scrubText, search, type VaultIndex } from "../search";

export type ReadContext = {
  client: GitHubClient;
  cfg: Config;
  index: () => Promise<VaultIndex>;
};

export type Page = { content: string; next_offset: number | null };

/** Dimensione massima di una pagina, in caratteri UTF-16 (unità di `offset`). */
export const PAGE_SIZE = 20000;
/** Percorso dell'indice del vault (radice). */
export const INDEX_PATH = "index.md";

export const TOOL_DESCRIPTIONS = {
  search_notes:
    "Search the vault by keywords. Returns up to `limit` matches with path, title and a short snippet. Use read_note to open one.",
  read_note:
    "Read a note by its vault-relative path. Long notes are paginated: call again with `offset` set to `next_offset` until it is null.",
  read_index: "Read the vault's index.md (the catalog of notes). Paginated like read_note.",
  get_instructions:
    "Read the vault's AI Agent Instructions note. Call it at the start of a session and follow it. Paginated like read_note.",
} as const;

/** Taglia una pagina da `offset` senza spezzare una coppia surrogata. */
export function paginate(text: string, offset = 0): Page {
  if (!Number.isInteger(offset) || offset < 0) throw new Error("offset must be a non-negative integer");
  if (offset >= text.length) return { content: "", next_offset: null };
  const isLow = (i: number) => (text.charCodeAt(i) & 0xfc00) === 0xdc00;
  const isHigh = (i: number) => (text.charCodeAt(i) & 0xfc00) === 0xd800;
  let start = offset;
  if (start > 0 && isLow(start) && isHigh(start - 1)) start--; // offset a metà coppia: si arretra
  let end = start + PAGE_SIZE;
  if (end >= text.length) return { content: text.slice(start), next_offset: null };
  if (isHigh(end - 1) && isLow(end)) end--; // non separare la coppia al confine
  return { content: text.slice(start, end), next_offset: end };
}

/**
 * Legge `path` e i percorsi riservati (in chiaro, solo in memoria) dallo STESSO
 * commit: il contenuto è ripulito con l'albero da cui proviene.
 */
async function readPinned(ctx: ReadContext, path: string): Promise<{ content: string; reserved: string[] }> {
  const { commitSha, treeSha } = await ctx.client.getHead();
  const { content } = await ctx.client.getFile(path, { ref: commitSha });
  const tree = await ctx.client.listTree(treeSha);
  return { content, reserved: tree.filter((e) => isReserved(e.path, ctx.cfg.reservedSegments)).map((e) => e.path) };
}

export async function search_notes(ctx: ReadContext, query: string, limit?: number) {
  return search(await ctx.index(), query, limit);
}

export async function read_note(ctx: ReadContext, path: string, offset?: number): Promise<Page> {
  const normalized = assertReadable(path, ctx.cfg.reservedSegments);
  if (normalized === "") throw new ReservedPathError("Invalid path");
  // Il controllo precede ogni accesso al vault: l'errore non dipende dall'esistenza del percorso.
  const { content, reserved } = await readPinned(ctx, normalized);
  const scrubbed = scrubText(content, reserved, ctx.cfg.reservedSegments, {
    indexNote: isCatalogNote(normalized),
  });
  return paginate(scrubbed, offset);
}

export async function read_index(ctx: ReadContext, offset?: number): Promise<Page> {
  const { content, reserved } = await readPinned(ctx, INDEX_PATH);
  const scrubbed = scrubText(content, reserved, ctx.cfg.reservedSegments, { indexNote: true });
  return paginate(scrubbed, offset);
}

/** Nota di istruzioni autorizzata dall'utente: nessuna ripulitura. */
export async function get_instructions(ctx: ReadContext, offset?: number): Promise<Page> {
  const path = assertReadable(ctx.cfg.instructionsPath, ctx.cfg.reservedSegments);
  if (path === "") throw new ReservedPathError("Invalid path");
  const { content } = await ctx.client.getFile(path);
  return paginate(content, offset);
}
