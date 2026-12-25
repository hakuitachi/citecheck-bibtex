import { RemoteWork } from "./crossref";
import { normalizeDoi } from "./similarity";

export interface OpenAlexOptions {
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
          const delayMs = 600 * (attempt + 1);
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

function parseOpenAlexWork(item: any): RemoteWork {
  const doi = normalizeDoi(item.doi);
  const authors: string[] = Array.isArray(item.authorships)
    ? item.authorships
        .map((a: any) => a?.author?.display_name || a?.raw_author_name || "")
        .filter(Boolean)
    : [];
  const venue = item.primary_location?.source?.display_name;
  const isRetracted = Boolean(item.is_retracted);
  const isPreprint =
    item.type === "preprint" ||
    (doi ? doi.startsWith("10.48550/arxiv.") : false) ||
    /arxiv|biorxiv|medrxiv/i.test(String(venue || ""));

  return {
    source: "openalex",
    doi,
    title: item.title || item.display_name,
    authors,
    year: typeof item.publication_year === "number" ? item.publication_year : undefined,
    venue,
    type: item.type,
    isRetracted,
    retractionNotice: isRetracted ? "Flagged is_retracted=true in OpenAlex" : undefined,
    url: item.id || (doi ? `https://doi.org/${doi}` : undefined),
    isPreprint,
  };
}

export async function lookupOpenAlexByDoi(
  doi: string,
  opts: OpenAlexOptions = {}
): Promise<{ work?: RemoteWork; notFound?: boolean; status: number; error?: string }> {
  const norm = normalizeDoi(doi);
  if (!norm) return { notFound: true, status: 400, error: "Invalid DOI format" };
  const fetchFn = opts.fetchFn || fetch;
  const mailto = opts.contactEmail?.trim();
  const q = mailto ? `?mailto=${encodeURIComponent(mailto)}` : "";
  const url = `https://api.openalex.org/works/https://doi.org/${encodeURIComponent(norm)}${q}`;
  const res = await fetchJsonWithRetry(
    url,
    { "User-Agent": buildUserAgent(opts.contactEmail), Accept: "application/json" },
    fetchFn,
    opts.timeoutMs ?? 12000,
    opts.maxRetries ?? 2
  );
  if (res.status === 404) return { notFound: true, status: 404 };
  if (!res.data?.id) {
    return { status: res.status, error: res.networkError || `HTTP ${res.status}` };
  }
  return { work: parseOpenAlexWork(res.data), status: res.status };
}

export async function searchOpenAlexByTitle(
  title: string,
  opts: OpenAlexOptions = {}
): Promise<{ works: RemoteWork[]; status: number; error?: string }> {
  const fetchFn = opts.fetchFn || fetch;
  const params = new URLSearchParams();
  // Use filter=title.search for higher precision & lower 503 rate than full-text search
  const cleaned = title.replace(/[{}:,]/g, " ").replace(/\s+/g, " ").trim();
  params.set("filter", `title.search:${cleaned}`);
  params.set("per-page", "5");
  if (opts.contactEmail?.trim()) {
    params.set("mailto", opts.contactEmail.trim());
  }
  const url = `https://api.openalex.org/works?${params.toString()}`;
  const res = await fetchJsonWithRetry(
    url,
    { "User-Agent": buildUserAgent(opts.contactEmail), Accept: "application/json" },
    fetchFn,
    opts.timeoutMs ?? 12000,
    opts.maxRetries ?? 2
  );
  if (!Array.isArray(res.data?.results)) {
    return { works: [], status: res.status, error: res.networkError || `HTTP ${res.status}` };
  }
  const works = (res.data.results as any[]).map(parseOpenAlexWork);
  return { works, status: res.status };
}
