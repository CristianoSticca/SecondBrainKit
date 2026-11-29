import type { Config } from "./config";

const API_VERSION = "2022-11-28";
/** Modalità git dei collegamenti simbolici. */
export const SYMLINK_MODE = "120000";

export class ConflictError extends Error {
  constructor(message = "The branch moved since the base commit; reload and retry") {
    super(message);
    this.name = "ConflictError";
  }
}

export class NotAFileError extends Error {
  constructor(message = "The path is not a regular file") {
    super(message);
    this.name = "NotAFileError";
  }
}

export class NonUtf8Error extends Error {
  constructor(message = "The file is not valid UTF-8; refusing to rewrite it") {
    super(message);
    this.name = "NonUtf8Error";
  }
}

export class RateLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RateLimitError";
  }
}

export class GitHubClient {
  private readonly base: string;
  private readonly branch: string;
  private readonly fetchFn: typeof fetch;

  constructor(
    cfg: Config,
    private readonly token: string,
    fetchFn?: typeof fetch,
  ) {
    // Never call fetch as a method of this instance: native fetch throws
    // "Illegal invocation" when `this` is not the global object.
    this.fetchFn = fetchFn ?? ((input, init) => fetch(input, init));
    // owner/name: encode each segment
    this.base = `https://api.github.com/repos/${encodePath(cfg.repo)}`;
    this.branch = cfg.branch;
  }

  async getHead(): Promise<{ commitSha: string; treeSha: string }> {
    const ref = await this.request<{ object: { sha: string } }>(
      "GET",
      `/git/ref/heads/${encodePath(this.branch)}`,
    );
    const commitSha = ref.object.sha;
    return { commitSha, treeSha: await this.getCommitTree(commitSha) };
  }

  /**
   * Note Markdown dell'albero. I collegamenti simbolici (mode 120000) sono esclusi:
   * l'API contents li seguirebbe servendo il file di destinazione (anche riservato).
   * `includeSymlinks` serve solo ai controlli di esistenza della scrittura.
   */
  async listTree(
    treeSha: string,
    opts: { includeSymlinks?: boolean } = {},
  ): Promise<{ path: string; sha: string; size: number; mode?: string }[]> {
    const res = await this.request<{
      truncated?: boolean;
      tree: { path: string; type: string; mode?: string; sha: string; size?: number }[];
    }>("GET", `/git/trees/${encodeURIComponent(treeSha)}?recursive=1`);
    if (res.truncated) {
      throw new Error("GitHub tree response is truncated: the vault is too large to list completely");
    }
    return res.tree
      .filter((e) => e.type === "blob" && e.path.endsWith(".md"))
      .filter((e) => opts.includeSymlinks === true || e.mode !== SYMLINK_MODE)
      .map((e) => ({ path: e.path, sha: e.sha, size: e.size ?? 0, mode: e.mode }));
  }

  /**
   * `strict` (percorso di scrittura): decodifica UTF-8 fatale che conserva il BOM;
   * un file non UTF-8 lancia NonUtf8Error invece di essere corrotto.
   * `ref` (SHA di un commit): legge da quello snapshot; senza, dal ramo configurato.
   * La risposta deve riguardare esattamente `path` (già normalizzato): un
   * collegamento simbolico seguito dall'API risponde con un altro percorso.
   */
  async getFile(path: string, opts: { strict?: boolean; ref?: string } = {}): Promise<{ content: string; sha: string }> {
    const strict = opts.strict === true;
    const ref = opts.ref ?? this.branch;
    const res = await this.request<{ type?: string; path?: string; sha: string; content?: string; encoding?: string }>(
      "GET",
      `/contents/${encodePath(path)}?ref=${encodeURIComponent(ref)}`,
    );
    if (
      Array.isArray(res) ||
      res === null ||
      typeof res !== "object" ||
      (res.type !== undefined && res.type !== "file") ||
      res.path !== path ||
      typeof res.sha !== "string"
    ) {
      throw new NotAFileError();
    }
    if (res.encoding === "base64" && typeof res.content === "string" && res.content.length > 0) {
      return { content: decodeBase64Utf8(res.content, strict), sha: res.sha };
    }
    // Files over 1 MB come back without inline content: read the blob instead
    const blob = await this.request<{ content: string; encoding: string }>(
      "GET",
      `/git/blobs/${encodeURIComponent(res.sha)}`,
    );
    if (blob.encoding !== "base64") throw new Error(`Unsupported blob encoding: ${blob.encoding}`);
    return { content: decodeBase64Utf8(blob.content, strict), sha: res.sha };
  }

  async commit(
    changes: { path: string; content: string }[],
    message: string,
    baseCommitSha: string,
  ): Promise<string> {
    if (changes.length === 0) throw new Error("No changes to commit");
    const baseTree = await this.getCommitTree(baseCommitSha);

    const entries: { path: string; mode: string; type: string; sha: string }[] = [];
    for (const change of changes) {
      const blob = await this.request<{ sha: string }>("POST", "/git/blobs", {
        content: change.content,
        encoding: "utf-8",
      });
      entries.push({ path: change.path, mode: "100644", type: "blob", sha: blob.sha });
    }

    const tree = await this.request<{ sha: string }>("POST", "/git/trees", {
      base_tree: baseTree,
      tree: entries,
    });
    const commit = await this.request<{ sha: string }>("POST", "/git/commits", {
      message,
      tree: tree.sha,
      parents: [baseCommitSha],
    });

    try {
      await this.request("PATCH", `/git/refs/heads/${encodePath(this.branch)}`, {
        sha: commit.sha,
        force: false,
      });
    } catch (e) {
      if (e instanceof HttpError && (e.status === 422 || e.status === 409)) throw new ConflictError();
      throw e;
    }
    return commit.sha;
  }

  private async getCommitTree(commitSha: string): Promise<string> {
    const c = await this.request<{ tree: { sha: string } }>(
      "GET",
      `/git/commits/${encodeURIComponent(commitSha)}`,
    );
    return c.tree.sha;
  }

  private async request<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
    const doFetch = this.fetchFn;
    const res = await doFetch(this.base + path, {
      method,
      headers: {
        Authorization: `Bearer ${this.token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": API_VERSION,
        "User-Agent": "second-brain-remote",
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    if (res.ok) return (await res.json()) as T;

    if (isRateLimited(res)) {
      throw new RateLimitError(rateLimitMessage(res));
    }
    let detail = "";
    try {
      const data = (await res.json()) as { message?: unknown };
      if (typeof data.message === "string") detail = `: ${data.message.slice(0, 200)}`;
    } catch {
      // body is not JSON; status alone is enough
    }
    throw new HttpError(res.status, `GitHub API ${method} error ${res.status}${detail}`);
  }
}

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "HttpError";
  }
}

function isRateLimited(res: Response): boolean {
  if (res.status !== 403 && res.status !== 429) return false;
  return (
    res.headers.get("x-ratelimit-remaining") === "0" ||
    res.headers.has("retry-after") ||
    res.status === 429
  );
}

function rateLimitMessage(res: Response): string {
  const reset = res.headers.get("x-ratelimit-reset");
  const retryAfter = res.headers.get("retry-after");
  if (reset && /^\d+$/.test(reset)) {
    return `GitHub rate limit reached; resets at ${new Date(Number(reset) * 1000).toISOString()}`;
  }
  if (retryAfter) return `GitHub rate limit reached; retry after ${retryAfter} seconds`;
  return "GitHub rate limit reached; retry later";
}

function encodePath(path: string): string {
  return path.split("/").map(encodeURIComponent).join("/");
}

function decodeBase64Utf8(b64: string, strict = false): string {
  const bin = atob(b64.replace(/\s/g, ""));
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  if (!strict) return new TextDecoder("utf-8").decode(bytes);
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new NonUtf8Error();
  }
}
