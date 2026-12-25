import { HygieneIssue } from "../bibtex/hygiene";
import { VerificationResult } from "../verify/verifier";

export interface FileScanReport {
  filePath: string;
  totalEntries: number;
  checkedOnlineCount: number;
  skippedFreeCount: number;
  hygieneIssues: HygieneIssue[];
  verificationResults: VerificationResult[];
}

export interface FullVerificationReport {
  generatedAt: string;
  tier: "free" | "pro";
  files: FileScanReport[];
  summary: {
    totalFiles: number;
    totalEntries: number;
    verified: number;
    mismatch: number;
    suspectedHallucination: number;
    retracted: number;
    arxivUpgradable: number;
    unverifiedNetwork: number;
    skippedFreeLimit: number;
    localHygieneIssues: number;
  };
}

export function buildReport(files: FileScanReport[], tier: "free" | "pro"): FullVerificationReport {
  const summary = {
    totalFiles: files.length,
    totalEntries: 0,
    verified: 0,
    mismatch: 0,
    suspectedHallucination: 0,
    retracted: 0,
    arxivUpgradable: 0,
    unverifiedNetwork: 0,
    skippedFreeLimit: 0,
    localHygieneIssues: 0,
  };

  for (const f of files) {
    summary.totalEntries += f.totalEntries;
    summary.localHygieneIssues += f.hygieneIssues.length;
    for (const r of f.verificationResults) {
      switch (r.status) {
        case "verified":
          summary.verified++;
          break;
        case "mismatch":
          summary.mismatch++;
          break;
        case "suspected_hallucination":
          summary.suspectedHallucination++;
          break;
        case "retracted":
          summary.retracted++;
          break;
        case "arxiv_published_available":
          summary.arxivUpgradable++;
          break;
        case "unverified_network":
          summary.unverifiedNetwork++;
          break;
        case "skipped_free_limit":
          summary.skippedFreeLimit++;
          break;
      }
    }
  }

  return {
    generatedAt: new Date().toISOString(),
    tier,
    files,
    summary,
  };
}

export function formatReportMarkdown(report: FullVerificationReport): string {
  const s = report.summary;
  const lines: string[] = [
    "# CiteCheck for BibTeX — Verification Report",
    "",
    `- **Generated**: ${report.generatedAt}`,
    `- **Edition**: ${report.tier.toUpperCase()}`,
    `- **Files scanned**: ${s.totalFiles} (${s.totalEntries} entries)`,
    "",
    "## Summary",
    "",
    "| Metric | Count |",
    "|---|---:|",
    `| Verified | ${s.verified} |`,
    `| Retracted | ${s.retracted} |`,
    `| Suspected Hallucination / Missing DOI | ${s.suspectedHallucination} |`,
    `| Metadata Mismatch | ${s.mismatch} |`,
    `| arXiv Preprint → Published Upgrade Available | ${s.arxivUpgradable} |`,
    `| Network / API Unverified | ${s.unverifiedNetwork} |`,
    `| Skipped (Free 30-entry cap) | ${s.skippedFreeLimit} |`,
    `| Local Hygiene Issues | ${s.localHygieneIssues} |`,
    "",
  ];

  for (const f of report.files) {
    lines.push("## File: `" + f.filePath + "`", "");
    const flagged = f.verificationResults.filter((r) => r.status !== "verified");
    if (flagged.length === 0 && f.hygieneIssues.length === 0) {
      lines.push("All checked references passed with no issues.", "");
      continue;
    }

    if (flagged.length > 0) {
      lines.push("### Online Verification Findings", "");
      lines.push("| Citekey | Line | Status | Details | Evidence |");
      lines.push("|---|---:|---|---|---|");
      for (const r of flagged) {
        const ev = r.evidenceUrls.length > 0 ? r.evidenceUrls.map((u) => `[link](${u})`).join(", ") : "—";
        const msg = r.message.replace(/\|/g, "\\|");
        lines.push("| `" + r.citekey + "` | " + r.line + " | " + r.status + " | " + msg + " | " + ev + " |");
      }
      lines.push("");
    }

    if (f.hygieneIssues.length > 0) {
      lines.push("### Local Hygiene Issues", "");
      lines.push("| Line | Severity | Code | Message |");
      lines.push("|---:|---|---|---|");
      for (const h of f.hygieneIssues) {
        lines.push("| " + h.line + " | " + h.severity + " | `" + h.code + "` | " + h.message.replace(/\|/g, "\\|") + " |");
      }
      lines.push("");
    }
  }

  lines.push(
    "---",
    "_Note: Automated bibliographic checks can occasionally produce false positives or misses due to publisher metadata gaps. Always confirm flagged citations via the evidence links before submission._",
    ""
  );

  return lines.join("\n");
}

export function formatReportJson(report: FullVerificationReport): string {
  return JSON.stringify(report, null, 2) + "\n";
}
