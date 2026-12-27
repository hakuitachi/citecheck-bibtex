import { RemoteWork } from "./crossref";

export interface ArxivLookupResult {
  work?: RemoteWork;
  notFound?: boolean;
  error?: string;
}

function decodeXmlEntities(s: string): string {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

/**
 * Look up an arXiv ID (e.g. "1906.02629") via the public arXiv Atom API.
 * No API key required.
 */
export async function lookupArxivById(
  arxivId: string,
  opts: { fetchFn?: typeof fetch; timeoutMs?: number } = {}
): Promise<ArxivLookupResult> {
  const fetchFn = opts.fetchFn || fetch;
  const timeoutMs = opts.timeoutMs ?? 12000;
  const cleanId = arxivId.trim().replace(/^arXiv:/i, "");
  const url = `https://export.arxiv.org/api/query?id_list=${encodeURIComponent(cleanId)}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchFn(url, {
      headers: {
        "User-Agent": "CiteCheck-BibTeX/0.1.7 (https://github.com/hakuitachi/citecheck-bibtex)",
        Accept: "application/atom+xml, application/xml, text/xml",
      },
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) {
      return { error: `HTTP ${res.status}` };
    }
    const xml = await res.text();
    const entryMatch = xml.match(/<entry>([\s\S]*?)<\/entry>/i);
    if (!entryMatch) {
      return { notFound: true };
    }
    const entryXml = entryMatch[1];
    // arXiv returns an <entry> with <title>Error</title> for invalid IDs
    const titleMatch = entryXml.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const rawTitle = titleMatch ? decodeXmlEntities(titleMatch[1]).replace(/\s+/g, " ").trim() : "";
    if (!rawTitle || /^error$/i.test(rawTitle)) {
      return { notFound: true };
    }
    const authors: string[] = [];
    const authorRe = /<author>[\s\S]*?<name>([\s\S]*?)<\/name>[\s\S]*?<\/author>/gi;
    let am: RegExpExecArray | null;
    while ((am = authorRe.exec(entryXml)) !== null) {
      const name = decodeXmlEntities(am[1]).replace(/\s+/g, " ").trim();
      if (name) authors.push(name);
    }
    const pubMatch = entryXml.match(/<published>(\d{4})-/i);
    const year = pubMatch ? Number(pubMatch[1]) : undefined;
    return {
      work: {
        source: "crossref", // compatible RemoteWork union; venue clarifies arXiv
        doi: `10.48550/arxiv.${cleanId.toLowerCase()}`,
        title: rawTitle,
        authors,
        year,
        venue: `arXiv:${cleanId}`,
        type: "preprint",
        isRetracted: false,
        isPreprint: true,
        url: `https://arxiv.org/abs/${cleanId}`,
      },
    };
  } catch (err: any) {
    clearTimeout(timer);
    return { error: err?.message || String(err) };
  }
}
