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

/** Notification shown when the Free tier left entries unchecked. Quantifies the remainder. */
export function freeLimitPrompt(c: CheckCounts): string {
  return (
    `CiteCheck Free checked ${c.checkedOnlineCount}/${c.totalEntries} entries ` +
    `(${c.verified} verified, ${c.flagged} flagged, ${c.hygieneIssues} local hygiene issues). ` +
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
    `Verified: ${c.verified}`,
    `Flagged: ${c.flagged}`,
    `Local hygiene issues: ${c.hygieneIssues}`,
    "Details are in the Problems panel.",
    proFooterLine(c),
  ];
  return lines.join("\n");
}
