/**
 * Normalization and similarity helpers for academic bibliographic metadata.
 */

export function normalizeDoi(raw?: string): string | undefined {
  if (!raw) return undefined;
  let doi = raw.trim();
  doi = doi.replace(/^https?:\/\/(dx\.)?doi\.org\//i, "");
  doi = doi.replace(/^doi:\s*/i, "");
  doi = doi.replace(/[.,;\s]+$/, "");
  doi = doi.toLowerCase();
  if (!/^10\.\d{4,9}\/\S+/.test(doi)) {
    return undefined;
  }
  return doi;
}

export function extractArxivId(entry: {
  eprint?: string;
  journal?: string;
  doi?: string;
  url?: string;
  archiveprefix?: string;
}): string | undefined {
  const candidates = [entry.eprint, entry.doi, entry.url, entry.journal].filter(Boolean) as string[];
  for (const text of candidates) {
    // Match 10.48550/arXiv.2301.12345 or arXiv:2301.12345v2 or arxiv.org/abs/2301.12345
    const modern = text.match(/(?:arxiv[.:\/\s]+|abs\/|pdf\/)(\d{4}\.\d{4,5})(?:v\d+)?/i);
    if (modern) return modern[1];
    // Plain eprint field like "1512.03385" when archiveprefix is arXiv or journal mentions arXiv
    if (
      text === entry.eprint &&
      /^(?:\d{4}\.\d{4,5})(?:v\d+)?$/.test(text.trim()) &&
      (!entry.archiveprefix || /arxiv/i.test(entry.archiveprefix))
    ) {
      return text.trim().replace(/v\d+$/i, "");
    }
  }
  return undefined;
}

export function stripLatex(text: string): string {
  return text
    // Replace common LaTeX dashes/quotes
    .replace(/---/g, " ")
    .replace(/--/g, " ")
    // Remove LaTeX commands like \textbf{...} keeping inner text
    .replace(/\\[a-zA-Z]+\*?\s*\{([^}]*)\}/g, "$1")
    // Handle LaTeX special letters like \L, \l, \O, \o
    .replace(/\\([LlOo])\b/g, "$1")
    // Remove standalone LaTeX accent escapes
    .replace(/\\['"`^~=.uvHcdb]\{?([a-zA-Z])\}?/g, "$1")
    .replace(/\\[a-zA-Z]+/g, " ")
    // Remove braces
    .replace(/[{}]/g, "")
    .replace(/&amp;/gi, " and ")
    .replace(/&/g, " and ")
    // Normalize Unicode diacritics (e.g. Müller -> Muller) while preserving CJK/Unicode letters
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

export function tokenizeTitle(title: string): string[] {
  const stop = new Set(["a", "an", "the", "of", "in", "on", "for", "to", "and", "with", "by", "from", "at"]);
  const rawTokens = stripLatex(title).split(" ").filter(Boolean);
  const out: string[] = [];
  for (const w of rawTokens) {
    if (/\p{Script=Han}/u.test(w)) {
      const chars = [...w];
      if (chars.length === 1) {
        out.push(chars[0]);
      } else {
        for (let i = 0; i < chars.length - 1; i++) {
          out.push(chars[i] + chars[i + 1]);
        }
      }
    } else if (w.length > 1 && !stop.has(w)) {
      out.push(w);
    }
  }
  return out;
}

/**
 * Computes combined Jaccard + Dice similarity in [0, 1] between two academic titles.
 */
export function titleSimilarity(a?: string, b?: string): number {
  if (!a || !b) return 0;
  const na = stripLatex(a);
  const nb = stripLatex(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;

  // Check if one cleanly starts with "retracted: " + the other
  const cleanA = na.replace(/^retracted\s+/, "");
  const cleanB = nb.replace(/^retracted\s+/, "");
  if (cleanA === cleanB) return 1;

  const ta = new Set(tokenizeTitle(cleanA));
  const tb = new Set(tokenizeTitle(cleanB));
  if (ta.size === 0 || tb.size === 0) return 0;

  let inter = 0;
  for (const t of ta) {
    if (tb.has(t)) inter++;
  }
  const jaccard = inter / (ta.size + tb.size - inter);
  const dice = (2 * inter) / (ta.size + tb.size);
  return 0.5 * jaccard + 0.5 * dice;
}

export function extractAuthorLastNames(authorField?: string): string[] {
  if (!authorField) return [];
  const parts = authorField.split(/\s+and\s+/i);
  const lastNames: string[] = [];
  for (const p of parts) {
    const cleaned = stripLatex(p);
    if (!cleaned) continue;
    if (p.includes(",")) {
      const surname = stripLatex(p.split(",")[0]);
      if (surname) lastNames.push(surname.split(" ").pop() || surname);
    } else {
      const tokens = cleaned.split(" ").filter(Boolean);
      if (tokens.length > 0) {
        lastNames.push(tokens[tokens.length - 1]);
      }
    }
  }
  return lastNames;
}

export function authorOverlap(bibAuthor?: string, remoteAuthors?: string[]): number {
  if (!bibAuthor || !remoteAuthors || remoteAuthors.length === 0) return 0;
  const local = new Set(extractAuthorLastNames(bibAuthor));
  const remote = new Set(
    remoteAuthors
      .map((a) => stripLatex(a).split(" ").pop() || "")
      .filter(Boolean)
  );
  if (local.size === 0 || remote.size === 0) return 0;
  let matches = 0;
  for (const n of local) {
    if (remote.has(n)) matches++;
  }
  return matches / Math.min(local.size, remote.size);
}

export function parseYear(raw?: string): number | undefined {
  if (!raw) return undefined;
  const m = raw.match(/\b(1[5-9]\d{2}|20\d{2})\b/);
  return m ? Number(m[1]) : undefined;
}
