// Indice di ricerca in memoria sul vault, con cache in Workers KV.
//
// Sicurezza (confine del connettore): le note sotto cartelle riservate non
// vengono MAI lette (il filtro avviene sull'elenco dell'albero, prima di
// qualsiasi getFile), e i collegamenti [[...]] che puntano a percorsi riservati
// sono rimossi dal testo indicizzato, dagli snippet e da index.md.
import type { Config } from "./config";
import type { GitHubClient } from "./github";
import { isReserved, normalizePath } from "./policy";

// Costanti di dimensionamento (vault attuale: ~251 note, ~12 MB).
/** Richieste getFile in parallelo: abbastanza per restare veloci, poche per non
 *  innescare i limiti secondari di GitHub né saturare le connessioni del Worker. */
export const FETCH_CONCURRENCY = 6;
/** Tetto di sicurezza sulle note da indicizzare (dimensione dell'indice in memoria e in cache).
 *  Oltre: errore esplicito, mai indice parziale servito come completo. */
export const MAX_NOTES = 1000;
/** Note rilette da GitHub in una sola invocazione (una richiesta ciascuna, contro il
 *  limite di subrequest del Worker: 50 sul piano Free, con altre ~5 per testa, albero e cache).
 *  Il primo riempimento avviene a lotti su più richieste; poi si rileggono solo le note cambiate. */
export const FETCH_BUDGET = 35;
/** KV accetta valori fino a 25 MiB: sopra questa soglia non si mette in cache. */
const MAX_CACHE_BYTES = 24 * 1024 * 1024;
/** Gli indici sono legati allo SHA dell'albero (immutabile): scadono da soli. */
const CACHE_TTL_SECONDS = 7 * 24 * 3600;
const CACHE_PREFIX = "vault-index:v3:";
/** Puntatore all'ultimo albero indicizzato: base per la ricostruzione incrementale. */
const HEAD_KEY = "vault-index:v3-head";

const SNIPPET_LENGTH = 180;
const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 50;
const REMOVED_LINK = "[…]";

// Pesi di ranking: titolo > percorso > frontmatter > corpo (corpo: max 10 occorrenze).
const W_TITLE = 10;
const W_PATH = 6;
const W_FRONTMATTER = 5;
const W_BODY = 1;
const BODY_OCCURRENCE_CAP = 10;

/** Sottoinsieme minimo di KVNamespace usato qui. */
export interface CacheLike {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
}

/** `sha`: impronta git del file da cui la nota è stata ricavata (base del riuso incrementale). */
export type IndexedNote = { path: string; title: string; frontmatter: string; body: string; sha?: string };

/** L'indice è in costruzione: servono altre richieste per completare il primo riempimento. */
export class IndexBuildingError extends Error {
  constructor(readonly done: number, readonly total: number) {
    super(`The vault is being indexed (${done} of ${total} notes): try again shortly`);
    this.name = "IndexBuildingError";
  }
}

/**
 * Ciò che finisce in cache (JSON compatto, una sola chiave per SHA dell'albero):
 * per ogni nota NON riservata, percorso, titolo, frontmatter e corpo già ripuliti
 * dai collegamenti riservati. Dei contenuti riservati restano solo HASH salati
 * (segmenti e suffissi di percorso), mai nomi, percorsi o testo in chiaro.
 */
export type VaultIndex = {
  treeSha: string;
  segmentHashes: string[];
  reservedHashes: string[];
  notes: IndexedNote[];
  /** Impronta del filtro (segmenti e percorsi riservati) con cui le note sono state ripulite. */
  filterId?: string;
  /** false: indice parziale, mai servito alla ricerca. */
  complete?: boolean;
  /** Note totali attese quando l'indice è parziale. */
  total?: number;
};

/** Forma di confronto per la ricerca: senza accenti, minuscola. */
function fold(s: string): string {
  return s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

function baseName(path: string): string {
  return fold((path.split("/").pop() ?? path).replace(/\.md$/i, "")).trim();
}

/**
 * Vero se la nota è un catalogo: un indice (nome base `index`), un log
 * (nome base `log`) o un file sotto una cartella `Logs` a qualsiasi profondità.
 * Le loro righe nominano altre note (anche riservate, dopo uno spostamento):
 * ogni riga con un collegamento riservato va omessa per intero, testo incluso.
 * Unico predicato, usato sia dall'indicizzazione sia dalla lettura.
 */
export function isCatalogNote(path: string): boolean {
  const base = baseName(path);
  if (base === "index" || base === "log") return true;
  return path.split("/").slice(0, -1).some((dir) => fold(dir).trim() === "logs");
}

/** Forma di confronto per i segmenti di percorso (stessa logica di policy.ts). */
function segFold(segment: string): string {
  const base = segment.normalize("NFKD").replace(/[\p{M}\p{Cf}]/gu, "").trim();
  let end = base.length;
  while (end > 0 && (base[end - 1] === "." || /\s/u.test(base[end - 1]))) end--;
  return base.slice(0, end).toLowerCase();
}

// SHA-256 sincrono (i nomi riservati non devono comparire in chiaro nell'indice né in cache).
const SHA_K = (() => {
  const primes: number[] = [];
  for (let n = 2; primes.length < 64; n++) if (primes.every((p) => n % p !== 0)) primes.push(n);
  return { k: primes.map((p) => Math.floor((Math.cbrt(p) % 1) * 2 ** 32)), h: primes.slice(0, 8).map((p) => Math.floor((Math.sqrt(p) % 1) * 2 ** 32)) };
})();
function sha256hex(message: string): string {
  const data = new TextEncoder().encode(message);
  const len = data.length;
  const padded = new Uint8Array(((len + 9 + 63) >> 6) << 6);
  padded.set(data);
  padded[len] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, Math.floor((len * 8) / 2 ** 32));
  view.setUint32(padded.length - 4, (len * 8) >>> 0);
  const h = SHA_K.h.slice();
  const w = new Array<number>(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));
  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let i = 0; i < 64; i++) {
      const t1 = (hh + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + SHA_K.k[i] + w[i]) >>> 0;
      const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
      hh = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    [a, b, c, d, e, f, g, hh].forEach((v, i) => (h[i] = (h[i] + v) >>> 0));
  }
  return h.map((v) => v.toString(16).padStart(8, "0")).join("");
}
const HASH_SALT = "second-brain-remote/reserved/v1:";
const hashOf = (s: string) => sha256hex(HASH_SALT + s).slice(0, 16);

/**
 * Riconosce i bersagli di collegamento riservati confrontando HASH (non testo):
 * - ogni segmento riservato (configurati + .obsidian/.git);
 * - ogni suffisso di percorso delle note riservate (nome semplice, percorso
 *   parziale, percorso completo), perché Obsidian risolve [[Sangue]] e
 *   [[Esami/Sangue]] per corrispondenza di suffisso.
 */
export class ReservedMatcher {
  private readonly segs: Set<string>;
  private readonly suffixes: Set<string>;
  constructor(readonly segmentHashes: string[], readonly suffixHashes: string[]) {
    this.segs = new Set(segmentHashes);
    this.suffixes = new Set(suffixHashes);
  }
  static from(segments: string[], reservedPaths: string[] = []): ReservedMatcher {
    const segs = new Set([...segments, ".obsidian", ".git"].map(segFold).filter((x) => x.length > 0).map(hashOf));
    const suf = new Set<string>();
    for (const path of reservedPaths) {
      let parts: string[];
      try {
        parts = normalizePath(path).replace(/\.md$/i, "").split("/").map(segFold);
      } catch {
        continue; // percorso non valido: nessun link valido può puntarci
      }
      for (let i = 0; i < parts.length; i++) suf.add(hashOf(parts.slice(i).join("/")));
    }
    return new ReservedMatcher([...segs].sort(), [...suf].sort());
  }
  /** Vero se il bersaglio (grezzo, non vuoto) è riservato o non normalizzabile (fail closed). */
  blocks(rawTarget: string): boolean {
    let normalized: string;
    try {
      normalized = normalizePath(rawTarget).replace(/\.md$/i, "");
    } catch {
      return true;
    }
    if (normalized === "") return true;
    const parts = normalized.split("/").map(segFold);
    if (parts.some((p) => p === "" || this.segs.has(hashOf(p)))) return true;
    // Obsidian risolve [[A/B]] solo verso note il cui percorso TERMINA con A/B:
    // conta l'intero target (un nome semplice è un suffisso di un solo segmento).
    return this.suffixes.has(hashOf(parts.join("/")));
  }
}

// Un [[...]] completo (gruppo 1) oppure un "[[" senza chiusura.
const WIKI = /(!?\[\[([^\]\n]{0,512})\]\])|\[\[/g; // lunghezza limitata: costo lineare
const MAX_SCAN_LINE = 4096;
const REFDEF = /^[ \t]{0,3}\[[^\]\n]+\]:[ \t]*(<[^>\n]*>|\S+)[^\n]*$/gm;
const HTMLATTR = /\b(?:href|src)\s*=\s*(?:"([^"\n]*)"|'([^'\n]*)'|([^\s>"']+))/gi;

type Span = { start: number; end: number; dests: string[] };

/**
 * Link Markdown inline `[t](dest "titolo")` con le regole CommonMark: destinazione
 * tra `<...>` (anche con spazi e parentesi) oppure senza `<>` con parentesi bilanciate.
 */
function inlineLinks(text: string): Span[] {
  const spans: Span[] = [];
  let pos = 0;
  for (;;) {
    const idx = text.indexOf("](", pos);
    if (idx < 0) break;
    let j = idx + 2;
    while (text[j] === " " || text[j] === "\t") j++;
    const eol = (from: number) => {
      const n = text.indexOf("\n", from);
      return n < 0 ? text.length : n;
    };
    const dests: string[] = [];
    let end: number;
    if (text[j] === "<") {
      const k = text.indexOf(">", j);
      if (k < 0 || k > eol(j)) {
        dests.push("\u0000"); // malformato: non analizzabile, fail closed
        end = eol(j);
      } else {
        dests.push(text.slice(j + 1, k));
        const m = text.indexOf(")", k + 1);
        end = m < 0 || m > eol(k) ? k + 1 : m + 1;
      }
    } else {
      let depth = 0;
      let k = j;
      while (k < text.length && !/\s/.test(text[k])) {
        if (text[k] === "\\") k++;
        else if (text[k] === "(") depth++;
        else if (text[k] === ")") {
          if (depth === 0) break;
          depth--;
        }
        k++;
      }
      dests.push(text.slice(j, k));
      if (text[k] === ")") end = k + 1;
      else {
        // spazio senza <>: titolo, oppure percorso con spazi. Si cerca la ")" che bilancia.
        let d = 0;
        let m = -1;
        for (let q = j; q < text.length && text[q] !== "\n"; q++) {
          if (text[q] === "\\") q++;
          else if (text[q] === "(") d++;
          else if (text[q] === ")") {
            if (d === 0) {
              m = q;
              break;
            }
            d--;
          }
        }
        end = m < 0 ? k : m + 1;
        const inner = text.slice(j, m < 0 ? k : m);
        if (m >= 0 && !/["']/.test(inner)) dests.push(inner);
      }
    }
    let start = idx;
    let depth = 1;
    for (let p = idx - 1; p >= 0 && text[p] !== "\n"; p--) {
      if (text[p] === "]") depth++;
      else if (text[p] === "[" && --depth === 0) {
        start = text[p - 1] === "!" ? p - 1 : p;
        break;
      }
    }
    spans.push({ start, end, dests });
    pos = Math.max(end, idx + 2);
  }
  return spans;
}

/** Percorso del vault nominato da un URI obsidian:// (parametri file/path/filepath, o forma vault/<nome>/<file>). */
function obsidianTargets(uri: string): string[] {
  const out: string[] = [];
  const q = uri.indexOf("?");
  if (q >= 0) {
    for (const pair of uri.slice(q + 1).split(/[&;]/)) {
      const eq = pair.indexOf("=");
      if (eq < 0) continue;
      const k = pair.slice(0, eq).toLowerCase();
      if (k === "file" || k === "path" || k === "filepath") out.push(pair.slice(eq + 1).split("#")[0].replace(/\+/g, " "));
    }
  }
  const legacy = /^obsidian:\/\/vault\/[^/?#]+\/([^?#]+)/i.exec(uri);
  if (legacy) out.push(legacy[1]);
  return out;
}

function wikiBlocked(inner: string, m: ReservedMatcher): boolean {
  let target = inner.split("|")[0];
  target = target.split("#")[0].split("^")[0].replace(/\\+$/, "").trim();
  if (target === "") return false; // collegamento interno alla nota ([[#titolo]])
  return m.blocks(target);
}

function mdBlocked(raw: string, m: ReservedMatcher): boolean {
  let t = raw.replace(/\\([()<>[\]])/g, "$1").trim();
  if (t === "\u0000") return true;
  if (/^obsidian:/i.test(t)) return obsidianTargets(t).some((x) => m.blocks(x));
  t = t.split("#")[0].trim();
  if (t === "") return false;
  if (/^[a-z][a-z0-9+.-]+:/i.test(t)) return false; // URL esterno, non un percorso del vault
  return m.blocks(t);
}

const htmlValue = (x: RegExpMatchArray | RegExpExecArray) => x[1] ?? x[2] ?? x[3] ?? "";
const spanBlocked = (sp: Span, m: ReservedMatcher) => sp.dests.some((d) => mdBlocked(d, m));

function replaceSpans(text: string, spans: Span[], m: ReservedMatcher): string {
  let out = "";
  let last = 0;
  for (const sp of spans) {
    if (sp.start < last || !spanBlocked(sp, m)) continue;
    out += text.slice(last, sp.start) + REMOVED_LINK;
    last = sp.end;
  }
  return out + text.slice(last);
}

/** Sostituisce con un segnaposto i collegamenti riservati; neutralizza solo i "[[" non chiusi. */
function stripReservedLinks(text: string, m: ReservedMatcher): string {
  let out = text.replace(WIKI, (all, link: string | undefined, inner: string) =>
    link === undefined ? "[ [" : wikiBlocked(inner, m) ? REMOVED_LINK : all,
  );
  // Per riga (i link inline non attraversano gli a capo); righe molto lunghe non si scansionano
  // (la scansione è quadratica): le copre solo la difesa a livello di riga (LineGuard).
  out = out
    .split("\n")
    .map((line) => (line.length > MAX_SCAN_LINE || !line.includes("](") ? line : replaceSpans(line, inlineLinks(line), m)))
    .join("\n");
  out = out.replace(REFDEF, (all, d: string) => (mdBlocked(d.replace(/^<|>$/g, ""), m) ? REMOVED_LINK : all));
  out = out.replace(HTMLATTR, (all, ...g: string[]) => (mdBlocked(g[0] ?? g[1] ?? g[2] ?? "", m) ? REMOVED_LINK : all));
  return out;
}

function lineHasBlockedLink(line: string, m: ReservedMatcher): boolean {
  if (line.includes("[[")) {
    for (const x of line.matchAll(WIKI)) {
      if (x[1] === undefined || wikiBlocked(x[2], m)) return true; // "[[" non chiuso: fail closed
    }
  }
  if (line.length <= MAX_SCAN_LINE && line.includes("](") && inlineLinks(line).some((sp) => spanBlocked(sp, m))) return true;
  if (line.includes("]:")) {
    for (const x of line.matchAll(REFDEF)) if (mdBlocked(x[1].replace(/^<|>$/g, ""), m)) return true;
  }
  if (/href|src/i.test(line)) {
    for (const x of line.matchAll(HTMLATTR)) if (mdBlocked(htmlValue(x), m)) return true;
  }
  return false;
}

/**
 * Toglie da index.md le righe con un collegamento riservato (wikilink o Markdown,
 * o non analizzabile, o con "[[" non chiuso): fail closed. Con soli `segments`
 * riconosce i percorsi che contengono un segmento riservato; il terzo parametro
 * (da `ReservedMatcher.from(segments, percorsiRiservati)`) aggiunge i link per
 * nome semplice o percorso parziale verso note riservate.
 */
export function filterIndexNote(text: string, segments: string[], matcher?: ReservedMatcher): string {
  const base = ReservedMatcher.from(segments);
  return text
    .split("\n")
    .filter((line) => !(lineHasBlockedLink(line, base) || (matcher && lineHasBlockedLink(line, matcher))))
    .join("\n");
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", sol: "/", bsol: "\\", period: ".", colon: ":", lowbar: "_",
  lpar: "(", rpar: ")", num: "#", quest: "?", percnt: "%", Tab: "\t", NewLine: "\n", nbsp: " ",
};

/**
 * Come i decoder HTML, consuma TUTTA la sequenza di cifre (zeri iniziali in
 * qualsiasi numero): `&#00000000047;` -> `/`. Un solo quantificatore greedy
 * seguito da `;?` non richiede backtracking, quindi la scansione resta lineare.
 * Valori oltre U+10FFFF (o con più di 8 cifre significative) diventano U+FFFD.
 */
function numericEntity(digits: string, radix: number): string {
  const sig = digits.replace(/^0+/, "");
  if (sig.length > 8) return "�";
  const n = sig === "" ? 0 : parseInt(sig, radix);
  return n <= 0x10ffff ? String.fromCodePoint(n) : "�";
}

function decodeEntities(s: string): string {
  return s
    .replace(/&#x([0-9a-f]+);?/gi, (_, h: string) => numericEntity(h, 16))
    .replace(/&#(\d+);?/g, (_, d: string) => numericEntity(d, 10))
    .replace(/&([a-z][a-z0-9]{1,31});/gi, (_, n: string) => NAMED_ENTITIES[n] ?? NAMED_ENTITIES[n.toLowerCase()] ?? "");
}

function percentDecode(s: string): string {
  return s.replace(/(?:%[0-9a-f]{2})+/gi, (run) => {
    try {
      return decodeURIComponent(run);
    } catch {
      return run;
    }
  });
}

/** Forma normalizzata di una riga: decodifica ripetuta di % ed entità, fold, `\` -> `/`, spazi attorno a `/` tolti. */
function normalizeLine(line: string): string {
  let cur = line;
  for (let i = 0; i < 8; i++) {
    const next = decodeEntities(percentDecode(cur));
    if (next === cur) break;
    cur = next;
  }
  return cur
    .normalize("NFKD")
    .replace(/[\p{M}\p{Cf}]/gu, "")
    .toLowerCase()
    .replace(/\\/g, "/")
    .replace(/\s+/g, " ")
    .replace(/ ?\/ ?/g, "/")
    .replace(/\/(?:\.\/)+/g, "/");
}

function containsAtBoundary(hay: string, needle: string): boolean {
  for (let i = hay.indexOf(needle); i >= 0; i = hay.indexOf(needle, i + 1)) {
    if (i === 0 || !/[\p{L}\p{N}_]/u.test(hay[i - 1])) return true;
  }
  return false;
}

/**
 * Difesa a livello di riga, in aggiunta ai parser di link: scarta la riga se, normalizzata,
 * contiene un suffisso di percorso riservato con almeno una "/", un segmento riservato seguito
 * da "/", oppure .obsidian/ o .git/. Usa percorsi in CHIARO, quindi vive solo durante la
 * costruzione dell'indice: non viene mai salvata né restituita.
 */
class LineGuard {
  private constructor(private readonly needles: string[]) {}
  static from(segments: string[], reservedPaths: string[]): LineGuard {
    const needles = new Set<string>();
    for (const seg of [...segments, ".obsidian", ".git"]) {
      const f = segFold(seg);
      if (f) needles.add(f + "/");
    }
    for (const path of reservedPaths) {
      let parts: string[];
      try {
        parts = normalizePath(path).replace(/\.md$/i, "").split("/").map(segFold);
      } catch {
        continue;
      }
      for (let i = 0; i < parts.length - 1; i++) needles.add(parts.slice(i).join("/"));
    }
    return new LineGuard([...needles]);
  }
  /** Come `filter`, ma ogni riga scartata diventa `placeholder` (le righe restano in posizione). */
  replaceLines(text: string, placeholder: string): string {
    return text
      .split("\n")
      .map((line) => {
        if (!/[/\\%&]/.test(line)) return line;
        const n = normalizeLine(line);
        return this.needles.some((needle) => containsAtBoundary(n, needle)) ? placeholder : line;
      })
      .join("\n");
  }
  filter(text: string): string {
    return text
      .split("\n")
      .filter((line) => {
        if (!/[/\\%&]/.test(line)) return true; // senza questi caratteri non può formarsi una "/"
        const n = normalizeLine(line);
        return !this.needles.some((needle) => containsAtBoundary(n, needle));
      })
      .join("\n");
  }
}

/** Segnaposto al posto di una riga omessa perché fa riferimento a contenuto riservato. */
export const REDACTED_LINE = "[riga omessa: riferimento a contenuto riservato]";

/**
 * Stessa ripulitura usata per l'indice, applicata al testo restituito in lettura:
 * i collegamenti riservati diventano "[…]" e le righe che nominano percorsi
 * riservati (LineGuard) diventano REDACTED_LINE. Con `indexNote` (vedi isCatalogNote)
 * anche le righe di indici e log con un collegamento riservato (o non analizzabile) vengono omesse.
 * `reservedPaths` (in chiaro) serve solo in memoria: non viene salvato né restituito.
 */
export function scrubText(
  text: string,
  reservedPaths: string[],
  segments: string[],
  opts: { indexNote?: boolean } = {},
): string {
  const matcher = ReservedMatcher.from(segments, reservedPaths);
  const guard = LineGuard.from(segments, reservedPaths);
  let out = text;
  if (opts.indexNote) {
    out = out
      .split("\n")
      .map((line) => (lineHasBlockedLink(line, matcher) ? REDACTED_LINE : line))
      .join("\n");
  }
  return guard.replaceLines(stripReservedLinks(out, matcher), REDACTED_LINE);
}

function splitFrontmatter(content: string): { frontmatter: string; body: string } {
  const m = /^﻿?---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(content);
  if (!m) return { frontmatter: "", body: content };
  return { frontmatter: m[1], body: content.slice(m[0].length) };
}

function deriveTitle(path: string, frontmatter: string, body: string): string {
  const fm = /^title:\s*(.+)$/im.exec(frontmatter);
  if (fm) return fm[1].trim().replace(/^["']|["']$/g, "");
  const h = /^#\s+(.+)$/m.exec(body);
  if (h) return h[1].trim();
  return (path.split("/").pop() ?? path).replace(/\.md$/i, "");
}

async function mapWithLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

function isStrArray(x: unknown): x is string[] {
  return Array.isArray(x) && x.every((v) => typeof v === "string");
}

function isNote(n: unknown): n is IndexedNote {
  const v = n as IndexedNote | null;
  return (
    !!v && typeof v === "object" && typeof v.path === "string" && typeof v.title === "string" &&
    typeof v.frontmatter === "string" && typeof v.body === "string" &&
    (v.sha === undefined || typeof v.sha === "string")
  );
}

/** Valida un valore letto dalla cache; null se qualcosa non torna (si ricostruisce). */
function validateCached(x: unknown, cfg: Config, expected: ReservedMatcher): VaultIndex | null {
  const v = x as VaultIndex | null;
  if (!v || typeof v !== "object" || typeof v.treeSha !== "string") return null;
  if (!isStrArray(v.segmentHashes) || !isStrArray(v.reservedHashes) || !Array.isArray(v.notes)) return null;
  // Il filtro dipende dalla configurazione: una cache costruita con altri segmenti non vale.
  if (v.segmentHashes.join() !== expected.segmentHashes.join()) return null;
  for (const n of v.notes) {
    if (!isNote(n) || isReserved(n.path, cfg.reservedSegments)) return null;
  }
  return v;
}

async function readCached(
  cache: CacheLike | undefined, key: string, cfg: Config, segmentsOnly: ReservedMatcher,
): Promise<VaultIndex | null> {
  if (!cache) return null;
  try {
    const hit = await cache.get(key);
    return hit ? validateCached(JSON.parse(hit), cfg, segmentsOnly) : null;
  } catch {
    return null; // cache illeggibile o corrotta: si ricostruisce
  }
}

async function writeCached(cache: CacheLike | undefined, treeSha: string, index: VaultIndex): Promise<void> {
  if (!cache) return;
  try {
    const json = JSON.stringify(index); // compatto, senza indentazione
    if (new TextEncoder().encode(json).length > MAX_CACHE_BYTES) return;
    await cache.put(CACHE_PREFIX + treeSha, json, { expirationTtl: CACHE_TTL_SECONDS });
    await cache.put(HEAD_KEY, treeSha, { expirationTtl: CACHE_TTL_SECONDS });
  } catch {
    // la cache è solo un'ottimizzazione: l'indice in memoria resta valido
  }
}

/**
 * Indice del vault al commit di testa. Ricostruzione incrementale: si parte dall'ultimo
 * indice in cache e si rileggono da GitHub solo le note nuove o cambiate (stessa impronta
 * git = stesso contenuto = stessa nota ripulita, a parità di filtro). Al più FETCH_BUDGET
 * letture per invocazione: se ne servono di più (primo riempimento) l'indice parziale viene
 * salvato e si lancia IndexBuildingError, senza mai servire un indice incompleto.
 */
export async function buildIndex(client: GitHubClient, cfg: Config, cache?: CacheLike): Promise<VaultIndex> {
  const { commitSha, treeSha } = await client.getHead();
  const segmentsOnly = ReservedMatcher.from(cfg.reservedSegments);

  // Stesso albero: indice completo in cache, oppure parziale da proseguire.
  const current = await readCached(cache, CACHE_PREFIX + treeSha, cfg, segmentsOnly);
  if (current && current.treeSha === treeSha && current.complete !== false) return current;

  const tree = await client.listTree(treeSha);
  // Filtro PRIMA di leggere qualunque contenuto.
  const readable = tree.filter((e) => !isReserved(e.path, cfg.reservedSegments));
  const reservedPaths = tree.filter((e) => isReserved(e.path, cfg.reservedSegments)).map((e) => e.path);
  if (readable.length > MAX_NOTES) {
    throw new Error(`Vault has too many notes to index safely (${readable.length} > ${MAX_NOTES})`);
  }
  const matcher = ReservedMatcher.from(cfg.reservedSegments, reservedPaths);
  const guard = LineGuard.from(cfg.reservedSegments, reservedPaths);
  const filterId = hashOf([...matcher.segmentHashes, "|", ...matcher.suffixHashes].join(","));

  // Base di riuso: l'indice parziale di questo albero, altrimenti l'ultimo indice salvato.
  let base: VaultIndex | null = current;
  if (!base && cache) {
    try {
      const prev = await cache.get(HEAD_KEY);
      if (prev) base = await readCached(cache, CACHE_PREFIX + prev, cfg, segmentsOnly);
    } catch {
      base = null;
    }
  }
  const reusable = new Map<string, IndexedNote>();
  if (base && base.filterId === filterId) {
    for (const n of base.notes) if (n.sha) reusable.set(n.path + "\0" + n.sha, n);
  }

  const kept: IndexedNote[] = [];
  const toFetch: typeof readable = [];
  for (const e of readable) {
    const hit = reusable.get(e.path + "\0" + e.sha);
    if (hit) kept.push(hit);
    else toFetch.push(e);
  }
  const batch = toFetch.slice(0, FETCH_BUDGET);

  const fetched = await mapWithLimit(batch, FETCH_CONCURRENCY, async (e): Promise<IndexedNote> => {
    // Letto dallo stesso commit dell'albero elencato: mai da una lettura del ramo in ritardo.
    let { content } = await client.getFile(e.path, { ref: commitSha });
    // Indici e log elencano anche note riservate: via la riga intera (link e testo) prima di indicizzare.
    if (isCatalogNote(e.path)) content = filterIndexNote(content, cfg.reservedSegments, matcher);
    const parts = splitFrontmatter(content);
    const frontmatter = guard.filter(stripReservedLinks(parts.frontmatter, matcher));
    const body = guard.filter(stripReservedLinks(parts.body, matcher));
    return { path: e.path, title: deriveTitle(e.path, frontmatter, body), frontmatter, body, sha: e.sha };
  });

  const notes = [...kept, ...fetched];
  notes.sort((a, b) => a.path.localeCompare(b.path));
  const complete = batch.length === toFetch.length;
  const index: VaultIndex = {
    treeSha, segmentHashes: matcher.segmentHashes, reservedHashes: matcher.suffixHashes, notes,
    filterId, complete, total: readable.length,
  };
  await writeCached(cache, treeSha, index);
  if (!complete) throw new IndexBuildingError(notes.length, readable.length);
  return index;
}

type Prepared = { notes: IndexedNote[]; folded: Folded[]; matcher: ReservedMatcher };
type Folded = { title: string; path: string; fm: string; body: string };
const preparedCache = new WeakMap<VaultIndex, Prepared>();

function prepare(index: VaultIndex): Prepared {
  let p = preparedCache.get(index);
  if (!p) {
    // Un indice alterato (es. note nulle) non deve far crollare la ricerca.
    const notes = (Array.isArray(index.notes) ? index.notes : []).filter(isNote);
    const folded = notes.map((n) => ({ title: fold(n.title), path: fold(n.path), fm: fold(n.frontmatter), body: fold(n.body) }));
    const matcher = new ReservedMatcher(
      isStrArray(index.segmentHashes) ? index.segmentHashes : [],
      isStrArray(index.reservedHashes) ? index.reservedHashes : [],
    );
    p = { notes, folded, matcher };
    preparedCache.set(index, p);
  }
  return p;
}

function tokenize(q: string): string[] {
  return [...new Set(fold(q).split(/[^\p{L}\p{N}]+/u).filter((t) => t.length >= 2))];
}

function countOccurrences(hay: string, needle: string, cap: number): number {
  let count = 0;
  let from = 0;
  while (count < cap) {
    const i = hay.indexOf(needle, from);
    if (i < 0) break;
    count++;
    from = i + needle.length;
  }
  return count;
}

function makeSnippet(
  note: IndexedNote,
  foldedBody: string,
  tokens: string[],
  matcher: ReservedMatcher,
): string {
  let pos = -1;
  for (const t of tokens) {
    const i = foldedBody.indexOf(t);
    if (i >= 0 && (pos < 0 || i < pos)) pos = i;
  }
  const start = Math.max(0, (pos < 0 ? 0 : pos) - 40);
  // Difesa in profondità: anche se l'indice fosse stato alterato, niente collegamenti riservati.
  // Si pulisce tutto il corpo prima di tagliare la finestra, così un [[...]] non resta mai a metà.
  const clean = stripReservedLinks(note.body, matcher);
  const text = clean.slice(start, start + SNIPPET_LENGTH * 2).replace(/\s+/g, " ").trim().slice(0, SNIPPET_LENGTH);
  return (start > 0 ? "…" : "") + text;
}

/**
 * Ricerca testuale: tutti i termini devono comparire (se nessuna nota li ha
 * tutti, si restituiscono quelle col maggior numero di termini). Punteggio:
 * titolo 10, percorso 6, frontmatter 5, corpo 1 per occorrenza (max 10).
 */
export function search(index: VaultIndex, query: string, limit = DEFAULT_LIMIT): { path: string; title: string; snippet: string }[] {
  const tokens = tokenize(query);
  if (tokens.length === 0) return [];
  const cap = Math.max(1, Math.min(Math.floor(limit) || DEFAULT_LIMIT, MAX_LIMIT));
  const { notes, folded, matcher } = prepare(index);

  const scored = notes.map((note, i) => {
    const f = folded[i];
    let matched = 0;
    let score = 0;
    for (const t of tokens) {
      const inTitle = f.title.includes(t);
      const inPath = f.path.includes(t);
      const inFm = f.fm.includes(t);
      const inBody = countOccurrences(f.body, t, BODY_OCCURRENCE_CAP);
      if (inTitle || inPath || inFm || inBody > 0) matched++;
      score += (inTitle ? W_TITLE : 0) + (inPath ? W_PATH : 0) + (inFm ? W_FRONTMATTER : 0) + inBody * W_BODY;
    }
    return { note, i, matched, score };
  });
  const best = scored.reduce((m, s) => Math.max(m, s.matched), 0);
  if (best === 0) return [];
  return scored
    .filter((s) => s.matched === best)
    .sort((a, b) => b.score - a.score || a.note.path.localeCompare(b.note.path))
    .slice(0, cap)
    .map((s) => ({ path: s.note.path, title: s.note.title, snippet: makeSnippet(s.note, folded[s.i].body, tokens, matcher) }));
}
