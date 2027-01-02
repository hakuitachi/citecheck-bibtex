import { Locale, isZhCn, pick } from "../i18n";

export interface CheckCounts {
  fileName: string;
  totalEntries: number;
  checkedOnlineCount: number;
  skippedFreeCount: number;
  verified: number;
  flagged: number;
  hygieneIssues: number;
  isPro: boolean;
}

function entryWord(n: number): string {
  return n === 1 ? "entry" : "entries";
}

function plural(n: number, one: string, many: string): string {
  return n + " " + (n === 1 ? one : many);
}

/** Label for entries whose metadata matched. Free does not check retractions, so it must not say "verified". */
export function matchedLabel(isPro: boolean, locale?: Locale): string {
  return pick(locale, isPro ? "verified" : "metadata matched", isPro ? "已验证" : "元数据已匹配");
}

export const FREE_RETRACTION_NOTE =
  "Retractions were not checked on the Free tier (retraction checks are a Pro feature).";

export const FREE_RETRACTION_NOTE_ZH_CN =
  "免费版未检查撤稿状态（撤稿检查为 Pro 功能）。";

/** Accuracy note appended to every Free-tier summary; the Free tier never claims retraction checks. */
export function freeRetractionNote(locale?: Locale): string {
  return pick(locale, FREE_RETRACTION_NOTE, FREE_RETRACTION_NOTE_ZH_CN);
}

/** One-line completion summary for the notification. */
export function finishedSummary(c: CheckCounts, locale?: Locale): string {
  if (isZhCn(locale)) {
    const head = c.isPro
      ? `CiteCheck 已完成：${c.verified}/${c.totalEntries} 已验证，${c.flagged} 处被标记`
      : `CiteCheck 已完成：${c.verified}/${c.totalEntries} 元数据已匹配，${c.flagged} 处被标记`;
    return (
      head +
      `，${c.hygieneIssues} 处本地规范性问题。` +
      (c.isPro ? "" : FREE_RETRACTION_NOTE_ZH_CN) +
      `请查看“问题”面板。`
    );
  }
  const head = c.isPro
    ? `CiteCheck finished: ${c.verified}/${c.totalEntries} verified, ${c.flagged} flagged`
    : `CiteCheck finished: ${c.verified}/${c.totalEntries} metadata matched, ${c.flagged} flagged`;
  const tail = `, ${plural(c.hygieneIssues, "local hygiene issue", "local hygiene issues")}. `;
  return head + tail + (c.isPro ? "" : FREE_RETRACTION_NOTE + " ") + "See Problems panel.";
}

/** Notification shown when the Free tier left entries unchecked. Quantifies the remainder. */
export function freeLimitPrompt(c: CheckCounts, locale?: Locale): string {
  if (isZhCn(locale)) {
    return (
      `CiteCheck 免费版已检查 ${c.checkedOnlineCount}/${c.totalEntries} 个条目` +
      `（${c.verified} 条元数据已匹配，${c.flagged} 处被标记，${c.hygieneIssues} 处本地规范性问题）。` +
      (c.isPro ? "" : FREE_RETRACTION_NOTE_ZH_CN) +
      `还有 ${c.skippedFreeCount} 个条目未检查（免费版限制）。解锁 Pro（$15）以检查它们。`
    );
  }
  return (
    `CiteCheck Free checked ${c.checkedOnlineCount}/${c.totalEntries} entries ` +
    `(${c.verified} ${matchedLabel(c.isPro)}, ${c.flagged} flagged, ${plural(c.hygieneIssues, "local hygiene issue", "local hygiene issues")}). ` +
    (c.isPro ? "" : FREE_RETRACTION_NOTE + " ") +
    `${c.skippedFreeCount} more ${entryWord(c.skippedFreeCount)} unchecked on Free tier. Unlock Pro ($15) to verify them.`
  );
}

/** One concise footer line for the check output. */
export function proFooterLine(c: Pick<CheckCounts, "skippedFreeCount" | "isPro">, locale?: Locale): string {
  if (isZhCn(locale)) {
    if (c.isPro) {
      return "CiteCheck Pro：无限条目、工作区扫描、撤稿检查、安全修复与报告导出已启用。";
    }
    if (c.skippedFreeCount > 0) {
      return (
        `Pro：免费版还有 ${c.skippedFreeCount} 个条目未检查。` +
        "升级后可使用无限条目、批量 DOI/Crossref/撤稿检查与报告导出。解锁 Pro（$15）。"
      );
    }
    return "Pro：无限条目、批量 DOI/Crossref/撤稿检查与报告导出。解锁 Pro（$15）。";
  }
  if (c.isPro) {
    return "CiteCheck Pro: unlimited entries, workspace scan, retraction checks, safe fix, and report export are active.";
  }
  if (c.skippedFreeCount > 0) {
    return (
      `Pro: ${c.skippedFreeCount} more ${entryWord(c.skippedFreeCount)} unchecked on Free tier — ` +
      "unlimited entries, batch DOI/Crossref/retraction checks, and report export. Unlock Pro ($15)."
    );
  }
  return "Pro: unlimited entries, batch DOI/Crossref/retraction checks, and report export. Unlock Pro ($15).";
}

/** Full text written to the CiteCheck output channel after a check. Ends with the Pro footer line. */
export function formatCheckOutput(c: CheckCounts, locale?: Locale): string {
  const lines = isZhCn(locale)
    ? [
        `CiteCheck：${c.fileName}`,
        `条目数：${c.totalEntries}`,
        `在线检查：${c.checkedOnlineCount}${c.isPro ? "（Pro）" : "（免费版，每文件前 30 条）"}`,
        c.isPro ? `已验证：${c.verified}` : `元数据已匹配：${c.verified}`,
        `被标记：${c.flagged}`,
        `本地规范性问题：${c.hygieneIssues}`,
        `详情见“问题”面板。`,
        ...(c.isPro ? [] : [FREE_RETRACTION_NOTE_ZH_CN]),
        proFooterLine(c, locale),
      ]
    : [
        `CiteCheck: ${c.fileName}`,
        `Entries: ${c.totalEntries}`,
        `Checked online: ${c.checkedOnlineCount}${c.isPro ? " (Pro)" : " (Free tier, first 30 per file)"}`,
        c.isPro ? `Verified: ${c.verified}` : `Metadata matched: ${c.verified}`,
        `Flagged: ${c.flagged}`,
        `Local hygiene ${c.hygieneIssues === 1 ? "issue" : "issues"}: ${c.hygieneIssues}`,
        "Details are in the Problems panel.",
        ...(c.isPro ? [] : [FREE_RETRACTION_NOTE]),
        proFooterLine(c, locale),
      ];
  return lines.join("\n");
}
