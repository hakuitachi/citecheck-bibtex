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
export function matchedLabel(isPro: boolean): string {
  return isPro ? "verified" : "metadata matched";
}

export const FREE_RETRACTION_NOTE =
  "Retractions were not checked on the Free tier (retraction checks are a Pro feature).";

/** One-line completion summary for the notification. */
export function finishedSummary(c: CheckCounts): string {
  const head = c.isPro
    ? `CiteCheck finished: ${c.verified}/${c.totalEntries} verified, ${c.flagged} flagged`
    : `CiteCheck finished: ${c.verified}/${c.totalEntries} metadata matched, ${c.flagged} flagged`;
  const tail = `, ${plural(c.hygieneIssues, "local hygiene issue", "local hygiene issues")}. `;
  return head + tail + (c.isPro ? "" : FREE_RETRACTION_NOTE + " ") + "See Problems panel.";
}

/** Notification shown when the Free tier left entries unchecked. Quantifies the remainder. */
export function freeLimitPrompt(c: CheckCounts): string {
  return (
    `CiteCheck Free checked ${c.checkedOnlineCount}/${c.totalEntries} entries ` +
    `(${c.verified} ${matchedLabel(c.isPro)}, ${c.flagged} flagged, ${plural(c.hygieneIssues, "local hygiene issue", "local hygiene issues")}). ` +
    (c.isPro ? "" : FREE_RETRACTION_NOTE + " ") +
    `${c.skippedFreeCount} more ${entryWord(c.skippedFreeCount)} unchecked on Free tier. Unlock Pro ($15) to verify them.`
  );
}

/** One concise footer line for the check output. */
export function proFooterLine(c: Pick<CheckCounts, "skippedFreeCount" | "isPro">): string {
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
export function formatCheckOutput(c: CheckCounts): string {
  const lines = [
    `CiteCheck: ${c.fileName}`,
    `Entries: ${c.totalEntries}`,
    `Checked online: ${c.checkedOnlineCount}${c.isPro ? " (Pro)" : " (Free tier, first 30 per file)"}`,
    c.isPro ? `Verified: ${c.verified}` : `Metadata matched: ${c.verified}`,
    `Flagged: ${c.flagged}`,
    `Local hygiene ${c.hygieneIssues === 1 ? "issue" : "issues"}: ${c.hygieneIssues}`,
    "Details are in the Problems panel.",
    ...(c.isPro ? [] : [FREE_RETRACTION_NOTE]),
    proFooterLine(c),
  ];
  return lines.join("\n");
}
