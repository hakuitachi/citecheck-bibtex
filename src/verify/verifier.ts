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
import { Locale, isZhCn, pick } from "../i18n";
import { freeRetractionNote } from "../report/checkSummary";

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
  locale?: Locale;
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

function buildSuggestedFixes(
  entry: BibEntry,
  work: RemoteWork,
  forArxivUpgrade: boolean,
  locale?: Locale
): SuggestedFieldFix[] {
  const fixes: SuggestedFieldFix[] = [];
  const localDoi = normalizeDoi(entry.fields.doi?.value);
  const localYear = parseYear(entry.fields.year?.value);

  if (work.doi && (!localDoi || (forArxivUpgrade && localDoi.startsWith("10.48550/arxiv.")))) {
    fixes.push({
      field: "doi",
      newValue: work.doi,
      reason: pick(
        locale,
        forArxivUpgrade
          ? `Upgrade arXiv DOI to published DOI (${work.doi})`
          : `Add verified DOI (${work.doi})`,
        forArxivUpgrade
          ? `将 arXiv DOI 升级为正式发表的 DOI（${work.doi}）`
          : `添加已匹配的 DOI（${work.doi}）`
      ),
    });
  }
  if (forArxivUpgrade && work.venue) {
    const venueField = entry.entryType === "inproceedings" ? "booktitle" : "journal";
    fixes.push({
      field: venueField,
      newValue: work.venue,
      reason: pick(
        locale,
        `Update preprint venue to published venue "${work.venue}"`,
        `将预印本出处更新为正式发表出处 “${work.venue}”`
      ),
    });
  }
  if (work.year && localYear && Math.abs(work.year - localYear) >= 1 && (forArxivUpgrade || Math.abs(work.year - localYear) >= 2)) {
    fixes.push({
      field: "year",
      newValue: String(work.year),
      reason: pick(
        locale,
        `Update year from ${localYear} to ${work.year} (per ${work.source})`,
        `将年份从 ${localYear} 更新为 ${work.year}（依据 ${work.source}）`
      ),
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
  const loc = opts.locale;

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
        const notice =
          cr.work?.retractionNotice ||
          oaWork?.retractionNotice ||
          pick(loc, "Retracted work", "已撤稿的文献");
        return {
          citekey: entry.citekey,
          line: entry.startLine,
          status: "retracted",
          message: pick(
            loc,
            `RETRACTED PAPER: ${notice}. Verify before citing.`,
            `已撤稿论文：${notice}。引用前请核实。`
          ),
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
          message: pick(
            loc,
            `DOI ${normDoi} resolves to a different paper: "${primary.title || "unknown"}" (${primary.year ?? "?"}) [title match ${Math.round(tScore * 100)}%].`,
            `DOI ${normDoi} 指向另一篇论文：“${primary.title || "未知"}”（${primary.year ?? "?"}）[标题匹配度 ${Math.round(tScore * 100)}%]。`
          ),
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
          message: pick(
            loc,
            `DOI ${normDoi} verified, but year mismatches (local: ${localYear}, ${primary.source}: ${primary.year}).`,
            `DOI ${normDoi} 已验证，但年份不匹配（本地：${localYear}，${primary.source}：${primary.year}）。`
          ),
          matchedWork: primary,
          evidenceUrls,
          titleScore: tScore,
          authorScore: aScore,
          suggestedFixes: buildSuggestedFixes(entry, primary, false, loc),
        };
      }

      return {
        citekey: entry.citekey,
        line: entry.startLine,
        status: "verified",
        message: pick(
          loc,
          `Verified via ${primary.source}${oaWork && cr.work ? " + OpenAlex" : ""}: "${primary.title || normDoi}" (${primary.year ?? "?"}).`,
          `已通过 ${primary.source}${oaWork && cr.work ? " 与 OpenAlex" : ""} 验证：“${primary.title || normDoi}”（${primary.year ?? "?"}）。`
        ),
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
        message: pick(
          loc,
          `DOI "${normDoi}" was NOT found in Crossref${opts.isPro ? " or OpenAlex" : ""}. Possible hallucinated or broken DOI.`,
          `在 Crossref${opts.isPro ? " 或 OpenAlex" : ""} 中未找到 DOI “${normDoi}”。可能是虚构或失效的 DOI。`
        ),
        evidenceUrls: [`https://doi.org/${normDoi}`],
      };
    }

    return {
      citekey: entry.citekey,
      line: entry.startLine,
      status: "unverified_network",
      message: pick(
        loc,
        `Could not verify DOI "${normDoi}" due to API/network error (${cr.error || cr.status}).`,
        `由于 API/网络错误，无法验证 DOI “${normDoi}”（${cr.error || cr.status}）。`
      ),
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
          message: pick(
            loc,
            `arXiv:${arxivId} has a published version: "${publishedBest.work.venue || "Published venue"}" (${publishedBest.work.year ?? "?"}, DOI: ${publishedBest.work.doi}).`,
            `arXiv:${arxivId} 已有正式发表版本：“${publishedBest.work.venue || "正式出版的期刊/会议"}”（${publishedBest.work.year ?? "?"}，DOI: ${publishedBest.work.doi}）。`
          ),
          matchedWork: publishedBest.work,
          evidenceUrls,
          titleScore: publishedBest.titleScore,
          authorScore: publishedBest.authorScore,
          suggestedFixes: buildSuggestedFixes(entry, publishedBest.work, true, loc),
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
          message: pick(
            loc,
            `Verified via arXiv (${arxivId}, title ${Math.round(tScore * 100)}%): "${ax.work.title}" (${ax.work.year ?? "?"}).`,
            `已通过 arXiv 验证（${arxivId}，标题匹配度 ${Math.round(tScore * 100)}%）：“${ax.work.title}”（${ax.work.year ?? "?"}）。`
          ),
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
        message: pick(
          loc,
          `arXiv:${arxivId} resolves to a different paper: "${ax.work.title || "unknown"}" (${ax.work.year ?? "?"}) [title ${Math.round(tScore * 100)}%, author ${Math.round(aScore * 100)}%].`,
          `arXiv:${arxivId} 指向另一篇论文：“${ax.work.title || "未知"}”（${ax.work.year ?? "?"}）[标题匹配度 ${Math.round(tScore * 100)}%，作者匹配度 ${Math.round(aScore * 100)}%]。`
        ),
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
      message: pick(
        loc,
        `Malformed DOI field "${rawDoi}". Does not match valid DOI syntax (10.xxxx/...).`,
        `DOI 字段格式有误：“${rawDoi}”。不符合有效的 DOI 语法（10.xxxx/...）。`
      ),
      evidenceUrls,
    };
  }

  if (!localTitle) {
    return {
      citekey: entry.citekey,
      line: entry.startLine,
      status: "mismatch",
      message: pick(
        loc,
        "Entry has neither a valid DOI nor a title; cannot verify online.",
        "该条目既没有有效 DOI 也没有标题，无法在线验证。"
      ),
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
      message: pick(
        loc,
        `Could not query Crossref for "${entry.citekey}" (${crSearch.error || crSearch.status}).`,
        `无法为 “${entry.citekey}” 查询 Crossref（${crSearch.error || crSearch.status}）。`
      ),
      evidenceUrls,
    };
  }

  const best = pickBestCandidate(entry, candidates, false);
  if (!best || best.titleScore < 0.65) {
    return {
      citekey: entry.citekey,
      line: entry.startLine,
      status: "suspected_hallucination",
      message: pick(
        loc,
        `No matching publication found in Crossref${opts.isPro ? " or OpenAlex" : ""} for title "${localTitle}". Suspected hallucinated or unindexed reference.`,
        `在 Crossref${opts.isPro ? " 或 OpenAlex" : ""} 中未找到与标题 “${localTitle}” 匹配的文献。疑似虚构或未被收录的参考文献。`
      ),
      evidenceUrls,
      titleScore: best?.titleScore ?? 0,
    };
  }

  if (best.work.url) evidenceUrls.push(best.work.url);

  if (opts.isPro && best.work.isRetracted) {
    const fallbackNotice = pick(loc, "Flagged retracted", "已被标记为撤稿");
    return {
      citekey: entry.citekey,
      line: entry.startLine,
      status: "retracted",
      message: pick(
        loc,
        `RETRACTED PAPER: ${best.work.retractionNotice || fallbackNotice}.`,
        `已撤稿论文：${best.work.retractionNotice || fallbackNotice}。`
      ),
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
      message: pick(
        loc,
        `Title matches "${best.work.title}" (${best.work.year ?? "?"}), but author last names do not overlap.`,
        `标题与 “${best.work.title}”（${best.work.year ?? "?"}）匹配，但作者姓氏没有重合。`
      ),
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
    message: pick(
      loc,
      `Matched via ${best.work.source} (title ${Math.round(best.titleScore * 100)}%): "${best.work.title}" (${best.work.year ?? "?"})${best.work.doi ? ` [DOI: ${best.work.doi}]` : ""}.`,
      `已通过 ${best.work.source} 匹配（标题匹配度 ${Math.round(best.titleScore * 100)}%）：“${best.work.title}”（${best.work.year ?? "?"}）${best.work.doi ? ` [DOI: ${best.work.doi}]` : ""}。`
    ),
    matchedWork: best.work,
    evidenceUrls,
    titleScore: best.titleScore,
    authorScore: best.authorScore,
    suggestedFixes: buildSuggestedFixes(entry, best.work, false, loc),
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
  const loc = opts.locale;

  for (let idx = 0; idx < entries.length; idx++) {
    const entry = entries[idx];
    if (idx >= limit) {
      results.push({
        citekey: entry.citekey,
        line: entry.startLine,
        status: "skipped_free_limit",
        message: pick(
          loc,
          `Skipped online check (Free tier checks first ${FREE_ONLINE_LIMIT} entries per file). ${entries.length - limit} more ${entries.length - limit === 1 ? "entry" : "entries"} unchecked on Free tier. Unlock Pro ($15) for unlimited & workspace-wide checks.`,
          `已跳过在线检查（免费版每文件仅检查前 ${FREE_ONLINE_LIMIT} 条）。还有 ${entries.length - limit} 个条目未检查（免费版限制）。解锁 Pro（$15）以获得无限次数与全工作区检查。`
        ),
        evidenceUrls: [],
      });
      continue;
    }

    const res = await verifyEntry(entry, opts);
    if (!opts.isPro && res.status === "verified") {
      // Free tier accuracy rule: metadata matched only, and never claim retraction checks.
      if (isZhCn(loc)) {
        const base = /^已通过/.test(res.message)
          ? res.message.replace(/^已通过\s*(.+?)\s*(?:验证|匹配)/, "元数据已匹配（$1）")
          : `元数据已匹配。${res.message}`;
        res.message = `${base} ${freeRetractionNote("zh-cn")}`;
      } else {
        res.message =
          (/^Verified\b/.test(res.message)
            ? res.message.replace(/^Verified\b/, "Metadata matched")
            : "Metadata matched. " + res.message) +
          " " +
          freeRetractionNote(loc);
      }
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
