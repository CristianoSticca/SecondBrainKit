// Entry del Worker: server MCP remoto (Streamable HTTP su /mcp) protetto da
// OAuth 2.1. Un solo Worker fa da server di autorizzazione per i client MCP
// (OAuthProvider: registrazione dinamica e CIMD, token, metadati) e da risorsa
// protetta. Il server MCP è senza stato (createMcpHandler): nessun Durable Object.
// Il token del repository (GITHUB_TOKEN) resta nell'ambiente del Worker e non
// compare mai in risposte, errori, log o risultati degli strumenti.

import { OAuthProvider, type OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";
import { AUTHORIZE_PATH, CALLBACK_PATH, baseUrl, handleAuthorize, handleCallback, isAllowedUser } from "./auth";
import { loadConfig, type Config, type Env } from "./config";
import { ConflictError, GitHubClient, HttpError, NonUtf8Error, NotAFileError, RateLimitError } from "./github";
import { InvalidPathError, ReservedPathError } from "./policy";
import { IndexBuildingError, buildIndex, type VaultIndex } from "./search";
import { TOOL_DESCRIPTIONS, get_instructions, read_index, read_note, search_notes, type ReadContext } from "./tools/read";
import { WRITE_TOOL_DESCRIPTIONS, WriteInputError, WritePathError, append_to_note, create_note } from "./tools/write";

export type Deps = { fetch: typeof fetch };

export const MCP_PATH = "/mcp";
const TOKEN_PATH = "/oauth/token";
const REGISTER_PATH = "/oauth/register";

/**
 * Registrazione dinamica aperta (richiesta dai client MCP) senza abuso di KV:
 * i client registrati scadono dopo 7 giorni (il provider rinnova quelli ancora
 * in uso a metà durata) e il corpo della registrazione è limitato a 16 KiB
 * (i metadati reali stanno in meno di 2 KiB). Il limite di frequenza è una
 * regola Cloudflare, non codice: vedi README.
 */
export const CLIENT_REGISTRATION_TTL_SECONDS = 7 * 24 * 3600;
export const MAX_REGISTRATION_BODY_BYTES = 16 * 1024;

export const TOOL_NAMES = [
  "search_notes",
  "read_note",
  "read_index",
  "get_instructions",
  "create_note",
  "append_to_note",
] as const;
export type ToolName = (typeof TOOL_NAMES)[number];

export const SERVER_INSTRUCTIONS = [
  "This server is the user's private memory: an Obsidian vault (their second brain).",
  "First thing in every session: call get_instructions and follow that note; read all pages until next_offset is null.",
  "Use search_notes, read_index and read_note to consult the vault before answering about past events, people, projects or decisions.",
  "Writes are limited to creating new notes (create_note) and dated appends to existing notes (append_to_note): nothing can be overwritten, moved or deleted.",
  "Meeting processing and routines are not done remotely: they wait for the user's computer.",
].join("\n");

const GENERIC_CONFIG_ERROR = "Server configuration error";
const MIN_COOKIE_KEY_LENGTH = 32;

function log(event: string, status?: number) {
  console.log(JSON.stringify(status === undefined ? { event } : { event, status }));
}

// ---------- Configurazione: fail closed ----------

function isKv(value: unknown): value is KVNamespace {
  return typeof value === "object" && value !== null && typeof (value as KVNamespace).get === "function";
}

function validBaseUrl(raw: unknown): boolean {
  if (typeof raw !== "string" || raw.trim() === "") return false;
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return false;
  }
  const loopback = url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) return false;
  return url.username === "" && url.password === "" && url.search === "" && url.hash === "" && (url.pathname === "/" || url.pathname === "");
}

/** Tutta la configurazione richiesta, o null: nessun server parzialmente funzionante. */
export function checkEnv(env: Env): Config | null {
  try {
    const cfg = loadConfig(env);
    const nonEmpty = (v: unknown) => typeof v === "string" && v.trim() !== "";
    if (!nonEmpty(env.GITHUB_OAUTH_CLIENT_ID) || !nonEmpty(env.GITHUB_OAUTH_CLIENT_SECRET)) return null;
    if (typeof env.COOKIE_ENCRYPTION_KEY !== "string" || env.COOKIE_ENCRYPTION_KEY.length < MIN_COOKIE_KEY_LENGTH) return null;
    if (!validBaseUrl(env.PUBLIC_BASE_URL)) return null;
    if (!isKv(env.OAUTH_KV) || !isKv(env.VAULT_CACHE)) return null;
    return cfg;
  } catch {
    return null;
  }
}

// ---------- Errori degli strumenti: messaggi brevi e senza segreti ----------

function redact(text: string, secrets: string[]): string {
  let out = text;
  for (const s of secrets) if (s && s.length >= 4) out = out.split(s).join("[redacted]");
  return out;
}

/**
 * Messaggio d'errore per il client. Solo testi fissi o costruiti dal codice
 * (mai il dettaglio di GitHub né stack trace); per sicurezza si rimuovono
 * comunque i segreti.
 */
export function toolErrorMessage(error: unknown, secrets: string[]): string {
  let msg: string;
  if (
    error instanceof ReservedPathError ||
    error instanceof InvalidPathError ||
    error instanceof WritePathError ||
    error instanceof WriteInputError ||
    error instanceof NotAFileError ||
    error instanceof NonUtf8Error ||
    error instanceof IndexBuildingError
  ) {
    msg = error.message;
  } else if (error instanceof ConflictError) {
    msg = "The vault changed during the save; retry";
  } else if (error instanceof RateLimitError) {
    msg = /^GitHub rate limit reached[\w\s:;.,-]*$/.test(error.message) ? error.message : "GitHub rate limit reached; retry later";
  } else if (error instanceof HttpError) {
    msg = error.status === 404 ? "Note not found" : `GitHub request failed (status ${error.status})`;
  } else {
    msg = "Internal error";
  }
  // Una sola riga, lunghezza limitata, segreti rimossi.
  return redact(msg.split("\n")[0].slice(0, 300), secrets);
}

// ---------- Strumenti ----------

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

function errorResult(text: string): ToolResult {
  return { content: [{ type: "text", text }], isError: true };
}

/**
 * Esegue uno strumento per una sessione. Ricontrolla login e id dalle props della
 * sessione (non solo al login) e costruisce il client GitHub per richiesta.
 */
export async function callTool(
  name: ToolName,
  args: Record<string, unknown>,
  env: Env,
  props: Record<string, unknown> | undefined,
  deps: Deps,
): Promise<ToolResult> {
  const cfg = checkEnv(env);
  if (!cfg) return errorResult(GENERIC_CONFIG_ERROR);
  if (!isAllowedUser(props?.login, props?.id, cfg)) {
    log("tool_denied", 403);
    return errorResult("Not authorized");
  }

  const client = new GitHubClient(cfg, env.GITHUB_TOKEN, deps.fetch);
  let indexPromise: Promise<VaultIndex> | undefined;
  const readCtx: ReadContext = {
    client,
    cfg,
    index: () => (indexPromise ??= buildIndex(client, cfg, env.VAULT_CACHE)),
  };
  const s = (k: string) => args[k] as string;
  const n = (k: string) => args[k] as number | undefined;

  try {
    let result: unknown;
    switch (name) {
      case "search_notes":
        result = await search_notes(readCtx, s("query"), n("limit"));
        break;
      case "read_note":
        result = await read_note(readCtx, s("path"), n("offset"));
        break;
      case "read_index":
        result = await read_index(readCtx, n("offset"));
        break;
      case "get_instructions":
        result = await get_instructions(readCtx, n("offset"));
        break;
      case "create_note":
        result = await create_note(
          { client, cfg },
          {
            path: s("path"),
            type: s("type"),
            tags: args.tags as string[],
            summary: s("summary"),
            body: s("body"),
          },
        );
        break;
      case "append_to_note":
        result = await append_to_note({ client, cfg }, { path: s("path"), text: s("text") });
        break;
      default:
        return errorResult("Unknown tool");
    }
    return { content: [{ type: "text", text: redact(JSON.stringify(result), [env.GITHUB_TOKEN]) }] };
  } catch (error) {
    log("tool_error");
    return errorResult(
      toolErrorMessage(error, [env.GITHUB_TOKEN, env.GITHUB_OAUTH_CLIENT_SECRET, env.COOKIE_ENCRYPTION_KEY]),
    );
  }
}

const offset = z.number().int().min(0).optional().describe("Character offset of the page; use next_offset from the previous page");
const notePath = z.string().min(1).max(1024).describe("Vault-relative path, e.g. wiki/concepts/Note.md");

const SCHEMAS = {
  search_notes: z.object({
    query: z.string().min(1).max(500).describe("Keywords to search for"),
    limit: z.number().int().min(1).max(50).optional().describe("Maximum number of results (default 10)"),
  }),
  read_note: z.object({ path: notePath, offset }),
  read_index: z.object({ offset }),
  get_instructions: z.object({ offset }),
  create_note: z.object({
    path: notePath,
    type: z.string().min(1).max(64).describe("Note type for the frontmatter, e.g. concept, project, log"),
    tags: z.array(z.string().max(64)).max(20).describe("Tags for the frontmatter"),
    summary: z.string().min(1).max(2000).describe("One-paragraph summary for '## For future agent'"),
    body: z.string().max(100000).describe("Note body in Markdown, without frontmatter"),
  }),
  append_to_note: z.object({
    path: notePath,
    text: z.string().min(1).max(100000).describe("Markdown text to append as a dated block"),
  }),
} satisfies Record<ToolName, z.ZodType>;

const DESCRIPTIONS: Record<ToolName, string> = { ...TOOL_DESCRIPTIONS, ...WRITE_TOOL_DESCRIPTIONS };
const READ_ONLY: ReadonlySet<ToolName> = new Set(["search_notes", "read_note", "read_index", "get_instructions"]);

function buildServer(env: Env, props: Record<string, unknown> | undefined, deps: Deps): McpServer {
  const server = new McpServer({ name: "second-brain-remote", version: "0.1.0" }, { instructions: SERVER_INSTRUCTIONS });
  for (const name of TOOL_NAMES) {
    server.registerTool(
      name,
      {
        description: DESCRIPTIONS[name],
        inputSchema: SCHEMAS[name],
        annotations: {
          readOnlyHint: READ_ONLY.has(name),
          destructiveHint: false,
          idempotentHint: READ_ONLY.has(name),
          openWorldHint: false,
        },
      },
      async (args: unknown) => callTool(name, (args ?? {}) as Record<string, unknown>, env, props, deps),
    );
  }
  return server;
}

// ---------- Worker ----------

function genericFailure(): Response {
  return new Response(GENERIC_CONFIG_ERROR, {
    status: 500,
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
  });
}

function makeProvider(base: string, deps: Deps): OAuthProvider<Env> {
  const apiHandler = {
    async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
      const cfg = checkEnv(env);
      if (!cfg) return genericFailure();
      const props = (ctx as ExecutionContext & { props?: Record<string, unknown> }).props;
      if (!isAllowedUser(props?.login, props?.id, cfg)) {
        log("session_denied", 403);
        return new Response("Forbidden", { status: 403, headers: { "Content-Type": "text/plain; charset=utf-8" } });
      }
      const handler = createMcpHandler(() => buildServer(env, props, deps), {
        route: MCP_PATH,
        allowedHostnames: [new URL(base).hostname],
      });
      return handler(request, env, ctx);
    },
  };

  const defaultHandler = {
    async fetch(request: Request, env: Env): Promise<Response> {
      const cfg = checkEnv(env);
      if (!cfg) return genericFailure();
      // OAuthProvider aggiunge i suoi helper all'ambiente del defaultHandler.
      const oauth = (env as Env & { OAUTH_PROVIDER: OAuthHelpers }).OAUTH_PROVIDER;
      const path = new URL(request.url).pathname;
      if (path === AUTHORIZE_PATH) return handleAuthorize(request, env, oauth);
      if (path === CALLBACK_PATH) return handleCallback(request, env, cfg, oauth, deps);
      if (path === "/" && request.method === "GET") {
        return new Response("second-brain-remote: MCP endpoint at /mcp", {
          headers: { "Content-Type": "text/plain; charset=utf-8" },
        });
      }
      return new Response("Not found", { status: 404 });
    },
  };

  return new OAuthProvider<Env>({
    apiRoute: MCP_PATH,
    apiHandler,
    defaultHandler,
    authorizeEndpoint: AUTHORIZE_PATH,
    tokenEndpoint: TOKEN_PATH,
    clientRegistrationEndpoint: REGISTER_PATH,
    clientRegistrationTTL: CLIENT_REGISTRATION_TTL_SECONDS,
    clientIdMetadataDocumentEnabled: true,
    resourceMetadata: {
      resource: `${base}${MCP_PATH}`,
      authorization_servers: [base],
      resource_name: "Second brain vault",
    },
    onError: ({ status, internal }) => {
      log(`oauth_error:${internal?.reason ?? "unknown"}`, status);
    },
  });
}

function tooLarge(): Response {
  log("registration_too_large", 413);
  return new Response(
    JSON.stringify({ error: "invalid_request", error_description: `Registration request too large (max ${MAX_REGISTRATION_BODY_BYTES} bytes)` }),
    { status: 413, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } },
  );
}

/**
 * Limita il corpo di POST /oauth/register prima di passarlo al provider: rifiuta
 * con 413 un Content-Length dichiarato troppo grande e, senza Content-Length,
 * legge al massimo MAX_REGISTRATION_BODY_BYTES. Restituisce la richiesta da
 * inoltrare (con il corpo già letto) oppure la risposta 413.
 */
async function limitRegistrationBody(request: Request): Promise<Request | Response> {
  const declared = request.headers.get("content-length");
  if (declared !== null && !(/^\d+$/.test(declared) && Number(declared) <= MAX_REGISTRATION_BODY_BYTES)) return tooLarge();
  const reader = request.body?.getReader();
  if (!reader) return request;
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_REGISTRATION_BODY_BYTES) {
      await reader.cancel().catch(() => undefined);
      return tooLarge();
    }
    chunks.push(value);
  }
  const body = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    body.set(c, at);
    at += c.byteLength;
  }
  return new Request(request, { body });
}

export function createWorker(deps: Deps = { fetch: (input, init) => fetch(input, init) }): ExportedHandler<Env> {
  const providers = new Map<string, OAuthProvider<Env>>();
  return {
    async fetch(request, env, ctx) {
      // Fail closed: senza configurazione completa non si serve nulla.
      if (!checkEnv(env)) {
        log("config_missing", 500);
        return genericFailure();
      }
      const base = baseUrl(env);
      let provider = providers.get(base);
      if (!provider) {
        provider = makeProvider(base, deps);
        providers.set(base, provider);
      }
      try {
        if (request.method === "POST" && new URL(request.url).pathname === REGISTER_PATH) {
          const limited = await limitRegistrationBody(request);
          if (limited instanceof Response) return limited;
          request = limited as typeof request;
        }
        return await provider.fetch(request, env, ctx);
      } catch {
        log("unhandled_error", 500);
        return new Response("Internal error", { status: 500, headers: { "Content-Type": "text/plain; charset=utf-8" } });
      }
    },
  };
}

export default createWorker();
