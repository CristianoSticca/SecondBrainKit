export interface Env {
  // Variabili non segrete (wrangler.toml)
  GITHUB_REPO: string;
  GITHUB_BRANCH?: string;
  RESERVED_SEGMENTS?: string;
  INSTRUCTIONS_PATH?: string;
  // L'unico account GitHub autorizzato (impostati al deploy): login E id numerico,
  // perché un login rinominato può essere preso da qualcun altro, l'id no.
  ALLOWED_GITHUB_LOGIN: string;
  ALLOWED_GITHUB_ID: string;
  // Segreti (wrangler secret put)
  GITHUB_TOKEN: string;
  GITHUB_OAUTH_CLIENT_ID: string;
  GITHUB_OAUTH_CLIENT_SECRET: string;
  COOKIE_ENCRYPTION_KEY: string;
  // URL pubblico del Worker (https://<nome>.<sottodominio>.workers.dev), impostato al deploy
  PUBLIC_BASE_URL: string;
  // Binding KV
  VAULT_CACHE: KVNamespace;
  OAUTH_KV: KVNamespace;
}

export type Config = {
  repo: string;
  branch: string;
  allowedLogin: string;
  /** Id numerico dell'utente GitHub autorizzato, in forma decimale (es. "1234567"). */
  allowedId: string;
  reservedSegments: string[];
  instructionsPath: string;
};

/** Id utente GitHub: solo cifre ASCII. */
const GITHUB_ID = /^[0-9]{1,20}$/;

const DEFAULT_INSTRUCTIONS_PATH = "wiki/concepts/AI Agent Instructions.md";

export function loadConfig(env: Env): Config {
  const repo = env.GITHUB_REPO?.trim();
  if (!repo) throw new Error("Missing configuration: GITHUB_REPO");
  const allowedLogin = env.ALLOWED_GITHUB_LOGIN?.trim();
  if (!allowedLogin) throw new Error("Missing configuration: ALLOWED_GITHUB_LOGIN");
  const allowedId = typeof env.ALLOWED_GITHUB_ID === "string" ? env.ALLOWED_GITHUB_ID : "";
  if (!GITHUB_ID.test(allowedId)) throw new Error("Missing or invalid configuration: ALLOWED_GITHUB_ID");
  if (!env.GITHUB_TOKEN?.trim()) throw new Error("Missing configuration: GITHUB_TOKEN");

  const reservedSegments = (env.RESERVED_SEGMENTS ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s.length > 0);

  return {
    repo,
    branch: env.GITHUB_BRANCH?.trim() || "main",
    allowedLogin,
    allowedId,
    reservedSegments,
    instructionsPath: env.INSTRUCTIONS_PATH?.trim() || DEFAULT_INSTRUCTIONS_PATH,
  };
}
