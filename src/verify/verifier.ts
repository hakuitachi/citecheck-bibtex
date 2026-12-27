import { BibEntry } from "../bibtex/parser";
import { lookupCrossrefByDoi, searchCrossrefByTitle, RemoteWork } from "./crossref";
import { lookupOpenAlexByDoi, searchOpenAlexByTitle } from "./openalex";
import { lookupArxivById } from "./arxiv";
import {
  normalizeDoi,
  extractArxivId,
  titleSimilarity,
  authorOverlap,
  parseYear,
} from "./similarity";

export const FREE_ONLINE_LIMIT = 30;

export type VerificationStatus =
  | "verified"
  | "mismatch"
  | "suspected_hallucination"
  | "retracted"
  | "arxiv_published_available"
  | "unverified_network"
  | "skipped_free_limit";

export interface SuggestedFieldFix {
  field: string;
  newValue: string;
  reason: string;
}

export interface VerificationResult {
  citekey: string;
  line: number;
  status: VerificationStatus;
  message: string;
  matchedWork?: RemoteWork;
  evidenceUrls: string[];
  titleScore?: number;
  authorScore?: number;
  suggestedFixes?: SuggestedFieldFix[];
}

export interface VerifyOptions {
  isPro: boolean;
  contactEmail?: string;
  fetchFn?: typeof fetch;
  delayMs?: number;
  onProgress?: (completed: number, total: number, citekey: string) => void;
}

function pickBestCandidate(
  entry: BibEntry,
  candidates: RemoteWork[],
  preferPublished = false
): { work: RemoteWork; titleScore: number; authorScore: number } | undefined {
  const localTitle = entry.fields.title?.value;
  const localAuthor = entry.fields.author?.value;
  const localYear = parseYear(entry.fields.year?.value);
  let best: { work: RemoteWork; titleScore: number; authorScore: number; rankScore: number } | undefined;

  for (const w of candidates) {
    const tScore = titleSimilarity(localTitle, w.title);
    const aScore = authorOverlap(localAuthor, w.authors);
    if (preferPublished && w.isPreprint) {
      continue;
    }
    const publishedBonus = preferPublished && !w.isPreprint && w.doi ? 0.15 : 0;
    const authorPenalty = localAuthor && w.authors.length > 0 && aScore === 0 ? -0.5 : 0;
    const yearBonus = localYear && w.year && Math.abs(localYear - w.year) <= 1 ? 0.08 : 0;
    const rankScore = tScore * 0.7 + aScore * 0.3 + publishedBonus + yearBonus + authorPenalty;
    if (!best || rankScore > best.rankScore) {
      best = { work: w, titleScore: tScore, authorScore: aScore, rankScore };
    }
  }
  return best ? { work: best.work, titleScore: best.titleScore, authorScore: best.authorScore } : undefined;
}

function buildSuggestedFixes(entry: BibEntry, work: RemoteWork, forArxivUpgrade: boolean): SuggestedFieldFix[] {
  const fixes: SuggestedFieldFix[] = [];
  const localDoi = normalizeDoi(entry.fields.doi?.value);
  const localYear = parseYear(entry.fields.year?.value);

  if (work.doi && (!localDoi || (forArxivUpgrade && localDoi.startsWith("10.48550/arxiv.")))) {
    fixes.push({
      field: "doi",
      newValue: work.doi,
      reason: forArxivUpgrade
        ? `Upgrade arXiv DOI to published DOI (${work.doi})`
        : `Add verified DOI (${work.doi})`,
    });
  }
  if (forArxivUpgrade && work.venue) {
    const venueField = entry.entryType === "inproceedings" ? "booktitle" : "journal";
    fixes.push({
      field: venueField,
      newValue: work.venue,
      reason: `Update preprint venue to published venue "${work.venue}"`,
    });
  }
  if (work.year && localYear && Math.abs(work.year - localYear) >= 1 && (forArxivUpgrade || Math.abs(work.year - localYear) >= 2)) {
    fixes.push({
      field: "year",
      newValue: String(work.year),
      reason: `Update year from ${localYear} to ${work.year} (per ${work.source})`,
    });
  }
  return fixes;
}

export async function verifyEntry(
  entry: BibEntry,
  opts: VerifyOptions
): Promise<VerificationResult> {
  const evidenceUrls: string[] = [];
  const rawDoi = entry.fields.doi?.value;
  const normDoi = normalizeDoi(rawDoi);
  const localTitle = entry.fields.title?.value;
  const localAuthor = entry.fields.author?.value;
  const localYear = parseYear(entry.fields.year?.value);
  const arxivId = extractArxivId({
    eprint: entry.fields.eprint?.value,
    journal: entry.fields.journal?.value,
    doi: rawDoi,
    url: entry.fields.url?.value,
    archiveprefix: entry.fields.archiveprefix?.value,
  });

  const apiOpts = {
    contactEmail: opts.contactEmail,
    fetchFn: opts.fetchFn,
  };

  // Case 1: Entry has a non-arXiv DOI -> check Crossref (and OpenAlex in Pro for retraction/fallback)
  if (normDoi && !normDoi.startsWith("10.48550/arxiv.")) {
    const cr = await lookupCrossrefByDoi(normDoi, apiOpts);
    let oaWork: RemoteWork | undefined;

    if (opts.isPro) {
      const oa = await lookupOpenAlexByDoi(normDoi, apiOpts);
      if (oa.work) oaWork = oa.work;
    }

    if (cr.work || oaWork) {
      const primary = cr.work || oaWork!;
      if (primary.url) evidenceUrls.push(primary.url);
      if (oaWork?.url && !evidenceUrls.includes(oaWork.url)) evidenceUrls.push(oaWork.url);

      // Check retraction (Pro feature; also warn if Crossref explicitly flags it in Pro)
      const retracted = opts.isPro && Boolean(cr.work?.isRetracted || oaWork?.isRetracted);
      if (retracted) {
        const notice = cr.work?.retractionNotice || oaWork?.retractionNotice || "Retracted work";
        return {
          citekey: entry.citekey,
          line: entry.startLine,
          status: "retracted",
          message: `RETRACTED PAPER: ${notice}. Verify before citing.`,
          matchedWork: primary,
          evidenceUrls,
          titleScore: titleSimilarity(localTitle, primary.title),
        };
      }

      const tScore = localTitle ? titleSimilarity(localTitle, primary.title) : 1;
      const aScore = localAuthor ? authorOverlap(localAuthor, primary.authors) : 1;
      const yearDiff = localYear && primary.year ? Math.abs(localYear - primary.year) : 0;

      if (localTitle && tScore < 0.55) {
        return {
          citekey: entry.citekey,
          line: entry.startLine,
          status: "mismatch",
          message: `DOI ${normDoi} resolves to a different paper: "${primary.title || "unknown"}" (${primary.year ?? "?"}) [title match ${Math.round(tScore * 100)}%].`,
          matchedWork: primary,
          evidenceUrls,
          titleScore: tScore,
          authorScore: aScore,
        };
      }

      if (yearDiff >= 2) {
        return {
          citekey: entry.citekey,
          line: entry.startLine,
          status: "mismatch",
          message: `DOI ${normDoi} verified, but year mismatches (local: ${localYear}, ${primary.source}: ${primary.year}).`,
          matchedWork: primary,
          evidenceUrls,
          titleScore: tScore,
          authorScore: aScore,
          suggestedFixes: buildSuggestedFixes(entry, primary, false),
        };
      }

      return {
        citekey: entry.citekey,
        line: entry.startLine,
        status: "verified",
        message: `Verified via ${primary.source}${oaWork && cr.work ? " + OpenAlex" : ""}: "${primary.title || normDoi}" (${primary.year ?? "?"}).`,
        matchedWork: primary,
        evidenceUrls,
        titleScore: tScore,
        authorScore: aScore,
      };
    }

    if (cr.notFound) {
      // DOI does not exist in Crossref (and not in OpenAlex if Pro)
      return {
        citekey: entry.citekey,
        line: entry.startLine,
        status: "suspected_hallucination",
        message: `DOI "${normDoi}" was NOT found in Crossref${opts.isPro ? " or OpenAlex" : ""}. Possible hallucinated or broken DOI.`,
        evidenceUrls: [`https://doi.org/${normDoi}`],
      };
    }

    return {
      citekey: entry.citekey,
      line: entry.startLine,
      status: "unverified_network",
      message: `Could not verify DOI "${normDoi}" due to API/network error (${cr.error || cr.status}).`,
      evidenceUrls,
    };
  }

  // Case 2: arXiv preprint entry -> in Pro, check if a peer-reviewed published version exists!
  if (arxivId && localTitle) {
    evidenceUrls.push(`https://arxiv.org/abs/${arxivId}`);
    if (opts.isPro) {
      const [crSearch, oaSearch] = await Promise.all([
        searchCrossrefByTitle(localTitle, localAuthor, apiOpts),
        searchOpenAlexByTitle(localTitle, apiOpts),
      ]);
      const combined = [...crSearch.works, ...oaSearch.works];
      const publishedBest = pickBestCandidate(entry, combined, true);
      if (
        publishedBest &&
        publishedBest.titleScore >= 0.8 &&
        publishedBest.work.doi &&
        !(localAuthor && publishedBest.work.authors.length > 0 && publishedBest.authorScore === 0)
      ) {
        if (publishedBest.work.url) evidenceUrls.push(publishedBest.work.url);
        return {
          citekey: entry.citekey,
          line: entry.startLine,
          status: "arxiv_published_available",
          message: `arXiv:${arxivId} has a published version: "${publishedBest.work.venue || "Published venue"}" (${publishedBest.work.year ?? "?"}, DOI: ${publishedBest.work.doi}).`,
          matchedWork: publishedBest.work,
          evidenceUrls,
          titleScore: publishedBest.titleScore,
          authorScore: publishedBest.authorScore,
          suggestedFixes: buildSuggestedFixes(entry, publishedBest.work, true),
        };
      }
    }
    // Verify the arXiv ID itself via arXiv Atom API before falling back to Crossref
    const ax = await lookupArxivById(arxivId, { fetchFn: opts.fetchFn });
    if (ax.work) {
      const tScore = titleSimilarity(localTitle, ax.work.title);
      const aScore = localAuthor ? authorOverlap(localAuthor, ax.work.authors) : 1;
      if (tScore >= 0.65 && !(localAuthor && ax.work.authors.length > 0 && aScore === 0)) {
        return {
          citekey: entry.citekey,
          line: entry.startLine,
          status: "verified",
          message: `Verified via arXiv (${arxivId}, title ${Math.round(tScore * 100)}%): "${ax.work.title}" (${ax.work.year ?? "?"}).`,
          matchedWork: ax.work,
          evidenceUrls,
          titleScore: tScore,
          authorScore: aScore,
        };
      }
      return {
        citekey: entry.citekey,
        line: entry.startLine,
        status: "mismatch",
        message: `arXiv:${arxivId} resolves to a different paper: "${ax.work.title || "unknown"}" (${ax.work.year ?? "?"}) [title ${Math.round(tScore * 100)}%, author ${Math.round(aScore * 100)}%].`,
        matchedWork: ax.work,
        evidenceUrls,
        titleScore: tScore,
        authorScore: aScore,
      };
    }
  }

  // Case 3: No valid DOI (or malformed DOI string) -> search by title (+ author)
  if (rawDoi && !normDoi) {
    return {
      citekey: entry.citekey,
      line: entry.startLine,
      status: "suspected_hallucination",
      message: `Malformed DOI field "${rawDoi}". Does not match valid DOI syntax (10.xxxx/...).`,
      evidenceUrls,
    };
  }

  if (!localTitle) {
    return {
      citekey: entry.citekey,
      line: entry.startLine,
      status: "mismatch",
      message: "Entry has neither a valid DOI nor a title; cannot verify online.",
      evidenceUrls,
    };
  }

  const crSearch = await searchCrossrefByTitle(localTitle, localAuthor, apiOpts);
  let candidates: RemoteWork[] = [...crSearch.works];
  if (opts.isPro) {
    const oaSearch = await searchOpenAlexByTitle(localTitle, apiOpts);
    candidates = [...candidates, ...oaSearch.works];
  }

  if (candidates.length === 0 && (crSearch.error || crSearch.status >= 500 || crSearch.status === 429)) {
    return {
      citekey: entry.citekey,
      line: entry.startLine,
      status: "unverified_network",
      message: `Could not query Crossref for "${entry.citekey}" (${crSearch.error || crSearch.status}).`,
      evidenceUrls,
    };
  }

  const best = pickBestCandidate(entry, candidates, false);
  if (!best || best.titleScore < 0.65) {
    return {
      citekey: entry.citekey,
      line: entry.startLine,
      status: "suspected_hallucination",
      message: `No matching publication found in Crossref${opts.isPro ? " or OpenAlex" : ""} for title "${localTitle}". Suspected hallucinated or unindexed reference.`,
      evidenceUrls,
      titleScore: best?.titleScore ?? 0,
    };
  }

  if (best.work.url) evidenceUrls.push(best.work.url);

  if (opts.isPro && best.work.isRetracted) {
    return {
      citekey: entry.citekey,
      line: entry.startLine,
      status: "retracted",
      message: `RETRACTED PAPER: ${best.work.retractionNotice || "Flagged retracted"}.`,
      matchedWork: best.work,
      evidenceUrls,
      titleScore: best.titleScore,
      authorScore: best.authorScore,
    };
  }

  // Check author mismatch if both present (even on exact title match to prevent wrong-author collisions)
  if (localAuthor && best.work.authors.length > 0 && best.authorScore === 0) {
    return {
      citekey: entry.citekey,
      line: entry.startLine,
      status: "mismatch",
      message: `Title matches "${best.work.title}" (${best.work.year ?? "?"}), but author last names do not overlap.`,
      matchedWork: best.work,
      evidenceUrls,
      titleScore: best.titleScore,
      authorScore: best.authorScore,
    };
  }

  return {
    citekey: entry.citekey,
    line: entry.startLine,
    status: "verified",
    message: `Matched via ${best.work.source} (title ${Math.round(best.titleScore * 100)}%): "${best.work.title}" (${best.work.year ?? "?"})${best.work.doi ? ` [DOI: ${best.work.doi}]` : ""}.`,
    matchedWork: best.work,
    evidenceUrls,
    titleScore: best.titleScore,
    authorScore: best.authorScore,
    suggestedFixes: buildSuggestedFixes(entry, best.work, false),
  };
}

export async function verifyEntries(
  entries: BibEntry[],
  opts: VerifyOptions
): Promise<{
  results: VerificationResult[];
  checkedOnlineCount: number;
  skippedFreeCount: number;
}> {
  const results: VerificationResult[] = [];
  const limit = opts.isPro ? entries.length : Math.min(entries.length, FREE_ONLINE_LIMIT);
  const delayMs = opts.delayMs ?? 150;

  for (let idx = 0; idx < entries.length; idx++) {
    const entry = entries[idx];
    if (idx >= limit) {
      results.push({
        citekey: entry.citekey,
        line: entry.startLine,
        status: "skipped_free_limit",
        message: `Skipped online check (Free tier checks first ${FREE_ONLINE_LIMIT} entries per file). ${entries.length - limit} more ${entries.length - limit === 1 ? "entry" : "entries"} unchecked on Free tier. Unlock Pro ($15) for unlimited & workspace-wide checks.`,
        evidenceUrls: [],
      });
      continue;
    }

    const res = await verifyEntry(entry, opts);
    if (!opts.isPro && res.status === "verified") {
      res.message =
        (/^Verified\b/.test(res.message) ? res.message.replace(/^Verified\b/, "Metadata matched") : "Metadata matched. " + res.message) +
        " Retractions were not checked on the Free tier.";
    }
    results.push(res);
    opts.onProgress?.(idx + 1, limit, entry.citekey);

    if (delayMs > 0 && idx + 1 < limit) {
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }

  return {
    results,
    checkedOnlineCount: limit,
    skippedFreeCount: Math.max(0, entries.length - limit),
  };
}
