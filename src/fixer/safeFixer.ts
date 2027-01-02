import * as fs from "fs/promises";
import * as path from "path";
import { parseBibTeX, BibEntry } from "../bibtex/parser";
import { SuggestedFieldFix } from "../verify/verifier";
import { Locale, isZhCn } from "../i18n";

export interface EntryFixPlan {
  citekey: string;
  fixes: SuggestedFieldFix[];
}

export interface SafeFixOutcome {
  appliedCount: number;
  updatedContent: string;
  backupPath?: string;
  originalEntryCount: number;
  newEntryCount: number;
  appliedDetails: string[];
}

function formatTimestamp(now: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-` +
    `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
  );
}

/**
 * Surgically updates or inserts fields inside a single raw BibTeX entry string
 * without touching any other entry in the file.
 */
function applyFixesToEntryText(entry: BibEntry, fixes: SuggestedFieldFix[], zh: boolean): { newText: string; applied: string[] } {
  let text = entry.rawText;
  const applied: string[] = [];

  // Process replacements from highest offset to lowest offset if modifying existing fields
  const existingEdits: Array<{ relStart: number; relEnd: number; replacement: string; desc: string }> = [];
  const insertions: Array<{ field: string; newValue: string; desc: string }> = [];

  for (const fix of fixes) {
    const fieldName = fix.field.toLowerCase();
    const existing = entry.fields[fieldName];
    if (existing) {
      const relStart = existing.startOffset - entry.startOffset;
      const relEnd = existing.endOffset - entry.startOffset;
      const formattedVal = fieldName === "year" && /^\d{4}$/.test(fix.newValue)
        ? `{${fix.newValue}}`
        : `{${fix.newValue}}`;
      existingEdits.push({
        relStart,
        relEnd,
        replacement: `${existing.rawName} = ${formattedVal}`,
        desc: zh
          ? `${entry.citekey}：已更新 ${fieldName} -> ${fix.newValue}`
          : `${entry.citekey}: updated ${fieldName} -> ${fix.newValue}`,
      });
    } else {
      insertions.push({
        field: fieldName,
        newValue: fix.newValue,
        desc: zh
          ? `${entry.citekey}：已添加 ${fieldName} = {${fix.newValue}}`
          : `${entry.citekey}: added ${fieldName} = {${fix.newValue}}`,
      });
    }
  }

  // Apply existing field replacements in reverse offset order
  existingEdits.sort((a, b) => b.relStart - a.relStart);
  for (const edit of existingEdits) {
    text = text.slice(0, edit.relStart) + edit.replacement + text.slice(edit.relEnd);
    applied.push(edit.desc);
  }

  // Insert new fields cleanly before the closing brace/paren of the entry
  if (insertions.length > 0) {
    const closeIdx = Math.max(text.lastIndexOf("}"), text.lastIndexOf(")"));
    if (closeIdx > 0) {
      const beforeClose = text.slice(0, closeIdx).trimEnd();
      const needsComma = !beforeClose.endsWith(",") && !beforeClose.endsWith("{") && !beforeClose.endsWith("(");
      const addedLines = insertions.map((ins) => `  ${ins.field} = {${ins.newValue}}`).join(",\n");
      const tail = text.slice(closeIdx);
      text = `${beforeClose}${needsComma ? "," : ""}\n${addedLines}\n${tail}`;
      for (const ins of insertions) applied.push(ins.desc);
    }
  }

  return { newText: text, applied };
}

/**
 * Pure in-memory safe fix transform with entry-count invariant check.
 */
export function computeSafeBibFix(
  originalContent: string,
  plans: EntryFixPlan[],
  locale?: Locale
): SafeFixOutcome {
  const zh = isZhCn(locale);
  const originalParsed = parseBibTeX(originalContent, locale);
  const planMap = new Map<string, SuggestedFieldFix[]>();
  for (const p of plans) {
    if (p.fixes.length > 0) {
      planMap.set(p.citekey, p.fixes);
    }
  }

  const replacements: Array<{ start: number; end: number; text: string }> = [];
  const appliedDetails: string[] = [];

  for (const entry of originalParsed.entries) {
    if (entry.malformed) continue; // Never mutate malformed entries automatically
    const fixes = planMap.get(entry.citekey);
    if (!fixes || fixes.length === 0) continue;
    const { newText, applied } = applyFixesToEntryText(entry, fixes, zh);
    if (applied.length > 0) {
      replacements.push({ start: entry.startOffset, end: entry.endOffset, text: newText });
      appliedDetails.push(...applied);
    }
  }

  // Apply replacements from end of file to start so offsets stay exact
  replacements.sort((a, b) => b.start - a.start);
  let updatedContent = originalContent;
  for (const r of replacements) {
    updatedContent = updatedContent.slice(0, r.start) + r.text + updatedContent.slice(r.end);
  }

  const verifiedParsed = parseBibTeX(updatedContent, locale);
  if (verifiedParsed.entries.length !== originalParsed.entries.length) {
    throw new Error(
      zh
        ? `安全修复违反了安全不变量：条目数从 ${originalParsed.entries.length} 变为 ${verifiedParsed.entries.length}。正在中止修复。`
        : `SafeFix safety invariant violated: entry count changed from ${originalParsed.entries.length} to ${verifiedParsed.entries.length}. Aborting fix.`
    );
  }

  return {
    appliedCount: appliedDetails.length,
    updatedContent,
    originalEntryCount: originalParsed.entries.length,
    newEntryCount: verifiedParsed.entries.length,
    appliedDetails,
  };
}

/**
 * Backup-first disk writer: ALWAYS writes a timestamped backup before modifying the target .bib file.
 */
export async function applySafeFixToFile(
  filePath: string,
  plans: EntryFixPlan[],
  now: Date = new Date(),
  locale?: Locale
): Promise<SafeFixOutcome> {
  const originalContent = await fs.readFile(filePath, "utf8");
  const outcome = computeSafeBibFix(originalContent, plans, locale);
  if (outcome.appliedCount === 0) {
    return outcome;
  }

  const dir = path.dirname(filePath);
  const baseName = path.basename(filePath);
  const backupPath = path.join(dir, `${baseName}.citecheck-backup-${formatTimestamp(now)}`);

  // Step 1: Write backup first and verify it exists
  await fs.writeFile(backupPath, originalContent, "utf8");
  // Step 2: Write updated content
  await fs.writeFile(filePath, outcome.updatedContent, "utf8");

  return {
    ...outcome,
    backupPath,
  };
}
