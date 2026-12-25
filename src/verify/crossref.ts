import { normalizeDoi } from "./similarity";

export interface RemoteWork {
  source: "crossref" | "openalex";
  doi?: string;
  title?: string;
  authors: string[];
  year?: number;
  venue?: string;
  type?: string;
  isRetracted: boolean;
  retractionNotice?: string;
  url?: string;
  isPreprint?: boolean;
}

export interface CrossrefOptions {
  contactEmail?: string;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  maxRetries?: number;
}

function buildUserAgent(email?: string): string {
  const cleanEmail = email?.trim();
  if (cleanEmail) {
    return `CiteCheck-BibTeX/0.1.0 (https://autoresearch.me; mailto:${cleanEmail})`;
  }
  return "CiteCheck-BibTeX/0.1.0 (https://autoresearch.me)";
}

async function fetchJsonWithRetry(
  url: string,
  headers: Record<string, string>,
  fetchFn: typeof fetch,
  timeoutMs: number,
  maxRetries: number
): Promise<{ status: number; data?: any; networkError?: string }> {
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetchFn(url, { headers, signal: controller.signal });
      clearTimeout(timer);
      if (res.status === 429 || res.status === 503 || res.status === 502) {
        if (attempt < maxRetries) {
          const retryAfter = Number(res.headers.get("retry-after") || "0");
          const delayMs = retryAfter > 0 ? Math.min(retryAfter * 1000, 4000) : 600 * (attempt + 1);
          await new Promise((r) => setTimeout(r, delayMs));
          continue;
        }
        return { status: res.status };
      }
      if (!res.ok) {
        return { status: res.status };
      }
      const data = await res.json();
      return { status: res.status, data };
    } catch (err: any) {
      clearTimeout(timer);
      if (attempt < maxRetries) {
        await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
        continue;
      }
      return { status: 0, networkError: err?.message || String(err) };
    }
  }
  return { status: 0, networkError: "Max retries exceeded" };
}

function parseCrossrefWork(item: any): RemoteWork {
  const title = Array.isArray(item.title) ? item.title[0] : item.title;
  const authors: string[] = Array.isArray(item.author)
    ? item.author
        .map((a: any) => [a.given, a.family].filter(Boolean).join(" ").trim() || a.name || "")
        .filter(Boolean)
    : [];
  const dateParts =
    item.published?.["date-parts"]?.[0] ||
    item["published-print"]?.["date-parts"]?.[0] ||
    item["published-online"]?.["date-parts"]?.[0] ||
    item.issued?.["date-parts"]?.[0];
  const year = Array.isArray(dateParts) && typeof dateParts[0] === "number" ? dateParts[0] : undefined;
  const venue = Array.isArray(item["container-title"])
    ? item["container-title"][0]
    : item["container-title"];
  const doi = normalizeDoi(item.DOI);

  // Detect retraction signals in Crossref metadata
  let isRetracted = false;
  let retractionNotice: string | undefined;

  if (typeof item.type === "string" && /retraction/i.test(item.type)) {
    isRetracted = true;
    retractionNotice = `Crossref work type is "${item.type}"`;
  }

  const updateTo = Array.isArray(item["update-to"]) ? item["update-to"] : [];
  for (const u of updateTo) {
    if (
      /retraction|withdrawal|expression-of-concern/i.test(String(u.type || "")) ||
      /retraction|retracted|withdrawal/i.test(String(u.label || ""))
    ) {
      isRetracted = true;
      retractionNotice = `Crossref update-to: ${u.label || u.type}${u.DOI ? ` (DOI: ${u.DOI})` : ""}`;
      break;
    }
  }

  if (!isRetracted && item.relation && typeof item.relation === "object") {
    for (const relKey of Object.keys(item.relation)) {
      if (/retract|withdraw/i.test(relKey)) {
        isRetracted = true;
        retractionNotice = `Crossref relation: ${relKey}`;
        break;
      }
    }
  }

  if (!isRetracted && typeof title === "string" && /^\s*RETRACTED\b/i.test(title)) {
    isRetracted = true;
    retractionNotice = "Title prefixed with RETRACTED in Crossref";
  }

  const isPreprint =
    item.type === "posted-content" ||
    (doi ? doi.startsWith("10.48550/arxiv.") : false) ||
    /arxiv|biorxiv|medrxiv/i.test(String(venue || ""));

  return {
    source: "crossref",
    doi,
    title,
    authors,
    year,
    venue,
    type: item.type,
    isRetracted,
    retractionNotice,
    url: doi ? `https://doi.org/${doi}` : item.URL,
    isPreprint,
  };
}

export async function lookupCrossrefByDoi(
  doi: string,
  opts: CrossrefOptions = {}
): Promise<{ work?: RemoteWork; notFound?: boolean; status: number; error?: string }> {
  const norm = normalizeDoi(doi);
  if (!norm) return { notFound: true, status: 400, error: "Invalid DOI format" };
  const fetchFn = opts.fetchFn || fetch;
  const mailto = opts.contactEmail?.trim();
  const q = mailto ? `?mailto=${encodeURIComponent(mailto)}` : "";
  const url = `https://api.crossref.org/works/${encodeURIComponent(norm)}${q}`;
  const res = await fetchJsonWithRetry(
    url,
    { "User-Agent": buildUserAgent(opts.contactEmail), Accept: "application/json" },
    fetchFn,
    opts.timeoutMs ?? 12000,
    opts.maxRetries ?? 2
  );
  if (res.status === 404) return { notFound: true, status: 404 };
  if (!res.data?.message) {
    return { status: res.status, error: res.networkError || `HTTP ${res.status}` };
  }
  return { work: parseCrossrefWork(res.data.message), status: res.status };
}

export async function searchCrossrefByTitle(
  title: string,
  author?: string,
  opts: CrossrefOptions = {}
): Promise<{ works: RemoteWork[]; status: number; error?: string }> {
  const fetchFn = opts.fetchFn || fetch;
  const params = new URLSearchParams();
  params.set("query.title", title);
  if (author) {
    const firstAuthor = author.split(/\s+and\s+/i)[0].replace(/[{}]/g, "").trim();
    if (firstAuthor) params.set("query.author", firstAuthor);
  }
  params.set("rows", "5");
  if (opts.contactEmail?.trim()) {
    params.set("mailto", opts.contactEmail.trim());
  }
  const url = `https://api.crossref.org/works?${params.toString()}`;
  const res = await fetchJsonWithRetry(
    url,
    { "User-Agent": buildUserAgent(opts.contactEmail), Accept: "application/json" },
    fetchFn,
    opts.timeoutMs ?? 12000,
    opts.maxRetries ?? 2
  );
  if (!res.data?.message?.items) {
    return { works: [], status: res.status, error: res.networkError || `HTTP ${res.status}` };
  }
  const works = (res.data.message.items as any[]).map(parseCrossrefWork);
  return { works, status: res.status };
}
