// Formati del vault (funzioni pure): data/ora Europe/Rome, frontmatter,
// righe di indice e di log. Nessun accesso a rete o file.

const ROME = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/Rome",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/** Data (AAAA-MM-GG) e ora (HH:MM) in Europe/Rome, gestendo ora legale e mezzanotte. */
export function rome(now: Date): { date: string; time: string } {
  const p: Record<string, string> = {};
  for (const part of ROME.formatToParts(now)) p[part.type] = part.value;
  const hour = p.hour === "24" ? "00" : p.hour;
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${hour}:${p.minute}` };
}

/** Stringa YAML tra virgolette doppie: niente uscita dal valore, niente chiavi extra. */
function yamlString(value: string): string {
  let out = "";
  for (const ch of value) {
    const code = ch.codePointAt(0)!;
    if (ch === '"') out += '\\"';
    else if (ch === "\\") out += "\\\\";
    else if (ch === "\n") out += "\\n";
    else if (ch === "\r") out += "\\r";
    else if (ch === "\t") out += "\\t";
    else if (code < 0x20 || code === 0x7f || code === 0x85 || code === 0x2028 || code === 0x2029 || code === 0xfeff) {
      out += `\\u${code.toString(16).padStart(4, "0")}`;
    } else out += ch;
  }
  return `"${out}"`;
}

/** Intestazione di una nota nuova: frontmatter, poi `## For future agent` e il riassunto. */
export function buildFrontmatter(n: { type: string; tags: string[]; summary: string; today: string }): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(n.today)) throw new Error("today must be an ISO date (YYYY-MM-DD)");
  const tags = n.tags.length === 0 ? "tags: []" : `tags:\n${n.tags.map((t) => `  - ${yamlString(t)}`).join("\n")}`;
  const summary = n.summary.replace(/\r\n?/g, "\n").trim();
  return `---\ntype: ${yamlString(n.type)}\ndate: ${n.today}\n${tags}\nai-first: true\n---\n\n## For future agent\n${summary}\n`;
}

function eolOf(text: string): string {
  return text.includes("\r\n") ? "\r\n" : "\n";
}

function assertSingleLine(value: string, what: string): void {
  if (/[\r\n]/.test(value)) throw new Error(`${what} must be a single line`);
}

/**
 * Inserisce `line` in fondo alla sezione `## section` (anche `## section/`),
 * prima del titolo successivo. Se la sezione manca la aggiunge in coda.
 * Non tocca altre righe, mantiene i fine riga ed è idempotente.
 */
export function insertIndexLine(index: string, section: string, line: string): string {
  assertSingleLine(line, "Index line");
  assertSingleLine(section, "Index section");
  const eol = eolOf(index);
  const lines = index.split("\n");
  const bare = (l: string) => l.replace(/\r$/, "");

  const link = /^- (\[\[[^\]]*\]\])/.exec(line)?.[1];
  if (lines.some((l) => bare(l) === line || (link !== undefined && bare(l).startsWith(`- ${link}`)))) {
    return index;
  }

  const heading = lines.findIndex((l) => {
    const t = bare(l).trimEnd();
    return t === `## ${section}` || t === `## ${section}/` || t === `## ${section.replace(/\/$/, "")}`;
  });
  if (heading === -1) {
    const base = index === "" || index.endsWith("\n") ? index : index + eol;
    return `${base}${base === "" ? "" : eol}## ${section}${eol}${line}${eol}`;
  }
  let end = lines.length;
  for (let i = heading + 1; i < lines.length; i++) {
    if (bare(lines[i]).startsWith("## ")) {
      end = i;
      break;
    }
  }
  let at = heading;
  for (let i = end - 1; i > heading; i--) {
    if (bare(lines[i]).trim() !== "") {
      at = i;
      break;
    }
  }
  if (at === lines.length - 1) {
    // Ultima riga del file senza fine riga: la si chiude e la nuova resta senza.
    if (eol === "\r\n") lines[at] += "\r";
    lines.push(line);
  } else {
    lines.splice(at + 1, 0, eol === "\r\n" ? `${line}\r` : line);
  }
  return lines.join("\n");
}

/** Intestazione di un file di log nuovo del giorno `date`. */
export function newLogFile(date: string): string {
  return `---\ntype: log\ndate: ${date}\ntags:\n  - log\nai-first: true\n---\n\n# ${date}\n`;
}

/** Aggiunge una riga di log in coda (separata da riga vuota). Log vuoto: file minimo. */
export function appendLogLine(log: string, line: string): string {
  assertSingleLine(line, "Log line");
  if (log === "") return `${line}\n`;
  const eol = eolOf(log);
  let out = log.endsWith("\n") ? log : log + eol;
  const last = out.slice(0, -1).split("\n").pop() ?? "";
  if (last.replace(/\r$/, "").trim() !== "") out += eol;
  return `${out}${line}${eol}`;
}
