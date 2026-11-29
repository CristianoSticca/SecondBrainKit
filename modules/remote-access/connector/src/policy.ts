// Politica dei percorsi riservati: il confine di sicurezza del connettore.
// Le cartelle riservate (salute, note private, diario) non devono mai essere
// raggiungibili da remoto. Principio: fail closed, nel dubbio si rifiuta.

export class InvalidPathError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidPathError";
  }
}

export class ReservedPathError extends Error {
  constructor(message = "Path is not accessible remotely") {
    super(message);
    this.name = "ReservedPathError";
  }
}

// Sempre riservati, indipendentemente dalla configurazione.
const ALWAYS_RESERVED = [".obsidian", ".git"];
const MAX_DECODE_ROUNDS = 8;
const MAX_RAW_LENGTH = 4096; // prima della decodifica: limita il lavoro
const MAX_PATH_LENGTH = 1024;
const MAX_SEGMENT_LENGTH = 255;
// Caratteri non validi in un percorso: significativi in un URL (? #) o riservati dal filesystem.
const INVALID_CHARS = /[?#*"<>|\p{Cc}\p{Zl}\p{Zp}]/u;

function decodeToFixedPoint(raw: string): string {
  let current = raw;
  for (let i = 0; i < MAX_DECODE_ROUNDS; i++) {
    let next: string;
    try {
      next = decodeURIComponent(current);
    } catch {
      throw new InvalidPathError("Malformed percent-encoding");
    }
    if (next === current) return current;
    current = next;
  }
  // Troppi livelli di codifica: sospetto, si rifiuta.
  throw new InvalidPathError("Too many encoding levels");
}

/**
 * Decodifica il percorso (anche più volte), converte i backslash, applica NFC,
 * risolve `.` e `..`. Rifiuta byte nulli, caratteri di controllo, percorsi
 * assoluti e risalite oltre la radice.
 */
export function normalizePath(raw: string): string {
  if (typeof raw !== "string") throw new InvalidPathError("Path must be a string");
  if (raw.length > MAX_RAW_LENGTH) throw new InvalidPathError("Path too long");
  const decoded = decodeToFixedPoint(raw).replace(/\\/g, "/").normalize("NFC");
  if (decoded.length > MAX_PATH_LENGTH) throw new InvalidPathError("Path too long");
  if (INVALID_CHARS.test(decoded)) throw new InvalidPathError("Invalid character in path");
  if (decoded.startsWith("/")) throw new InvalidPathError("Absolute paths are not allowed");

  const out: string[] = [];
  for (const segment of decoded.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      if (out.length === 0) throw new InvalidPathError("Path escapes the vault root");
      out.pop();
      continue;
    }
    if (segment.length > MAX_SEGMENT_LENGTH) throw new InvalidPathError("Segment too long");
    out.push(segment);
  }
  return out.join("/");
}

/** Forma di confronto: senza spazi/punti finali, accenti, caratteri invisibili, maiuscole. */
function fold(segment: string): string {
  const base = segment
    .normalize("NFKD")
    .replace(/[\p{M}\p{Cf}]/gu, "")
    .trim();
  let end = base.length;
  while (end > 0 && (base[end - 1] === "." || /\s/u.test(base[end - 1]))) end--;
  return base.slice(0, end).toLowerCase();
}

/**
 * Vero se un qualsiasi segmento del percorso (confrontato senza maiuscole e
 * senza accenti) è riservato, o se è `.obsidian`/`.git`. Un percorso non
 * valido è considerato riservato.
 */
export function isReserved(path: string, segments: string[]): boolean {
  let normalized: string;
  try {
    normalized = normalizePath(path);
  } catch {
    return true;
  }
  const reserved = new Set(
    [...segments, ...ALWAYS_RESERVED].map(fold).filter((s) => s.length > 0),
  );
  return normalized.split("/").some((segment) => {
    const folded = fold(segment);
    // Un segmento che si riduce a vuoto (es. "...") è anomalo: si rifiuta.
    return folded === "" ? segment !== "" : reserved.has(folded);
  });
}

/**
 * Il chiamante deve usare il percorso restituito (mai l'input grezzo) e
 * codificare ogni segmento con `encodeURIComponent` prima di inserirlo in un URL.
 * Restituisce il percorso normalizzato o lancia `ReservedPathError`. */
export function assertReadable(path: string, segments: string[]): string {
  let normalized: string;
  try {
    normalized = normalizePath(path);
  } catch {
    throw new ReservedPathError("Invalid path");
  }
  if (isReserved(normalized, segments)) throw new ReservedPathError();
  return normalized;
}
