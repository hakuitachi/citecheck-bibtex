import { BibEntry, ParseResult } from "./parser";
import { normalizeDoi, stripLatex, titleSimilarity, parseYear } from "../verify/similarity";
import { Locale, isZhCn } from "../i18n";

export type HygieneSeverity = "error" | "warning" | "info";

export type HygieneCode =
  | "duplicate_citekey"
  | "duplicate_doi"
  | "near_duplicate_title"
  | "missing_required_field"
  | "invalid_citekey"
  | "unbalanced_braces"
  | "placeholder_value"
  | "invalid_year"
  | "unused_citekey"
  | "missing_citekey_in_bib";

export interface HygieneIssue {
  code: HygieneCode;
  severity: HygieneSeverity;
  message: string;
  line: number; // 1-based
  citekey?: string;
}

const REQUIRED_FIELDS: Record<string, string[][]> = {
  article: [["author"], ["title"], ["journal"], ["year"]],
  inproceedings: [["author"], ["title"], ["booktitle"], ["year"]],
  conference: [["author"], ["title"], ["booktitle"], ["year"]],
  book: [["author", "editor"], ["title"], ["publisher"], ["year"]],
  incollection: [["author"], ["title"], ["booktitle"], ["publisher"], ["year"]],
  inbook: [["author", "editor"], ["title"], ["chapter", "pages"], ["publisher"], ["year"]],
  phdthesis: [["author"], ["title"], ["school"], ["year"]],
  mastersthesis: [["author"], ["title"], ["school"], ["year"]],
  techreport: [["author"], ["title"], ["institution"], ["year"]],
  misc: [["title"]],
};

const PLACEHOLDER_RE = /\b(todo|tbd|fixme|xxxx|placeholder|coming\s+soon)\b|\?\?\?/i;

export function runLocalHygiene(parsed: ParseResult, locale?: Locale): HygieneIssue[] {
  const issues: HygieneIssue[] = [];
  const zh = isZhCn(locale);

  for (const syn of parsed.syntaxIssues) {
    issues.push({
      code: "unbalanced_braces",
      severity: "error",
      message: syn.message,
      line: syn.line,
      citekey: syn.citekey,
    });
  }

  const seenKeys = new Map<string, number>();
  const seenDois = new Map<string, { citekey: string; line: number }>();
  const titleRecords: Array<{ citekey: string; title: string; norm: string; line: number }> = [];

  for (const entry of parsed.entries) {
    // 1. Citekey checks
    if (!entry.citekey) {
      issues.push({
        code: "invalid_citekey",
        severity: "error",
        message: zh
          ? `@${entry.entryType} 条目缺少引用键（citekey）。`
          : `Entry @${entry.entryType} is missing a citekey.`,
        line: entry.citekeyLine,
      });
    } else {
      const lowerKey = entry.citekey.toLowerCase();
      if (seenKeys.has(lowerKey)) {
        issues.push({
          code: "duplicate_citekey",
          severity: "error",
          message: zh
            ? `引用键 “${entry.citekey}” 重复（首次出现在第 ${seenKeys.get(lowerKey)} 行）。`
            : `Duplicate citekey "${entry.citekey}" (first seen on line ${seenKeys.get(lowerKey)}).`,
          line: entry.citekeyLine,
          citekey: entry.citekey,
        });
      } else {
        seenKeys.set(lowerKey, entry.citekeyLine);
      }

      if (/\s/.test(entry.citekey) || /[^A-Za-z0-9_:.\/-]/.test(entry.citekey)) {
        issues.push({
          code: "invalid_citekey",
          severity: "warning",
          message: zh
            ? `引用键 “${entry.citekey}” 包含空格或非 ASCII/特殊字符，可能导致 LaTeX/BibTeX 出错。`
            : `Citekey "${entry.citekey}" contains spaces or non-ASCII/special characters that may break LaTeX/BibTeX.`,
          line: entry.citekeyLine,
          citekey: entry.citekey,
        });
      }
    }

    // 2. Required fields per entry type
    const reqGroups = REQUIRED_FIELDS[entry.entryType];
    if (reqGroups) {
      for (const group of reqGroups) {
        const hasAny = group.some((f) => entry.fields[f] && entry.fields[f].value.trim().length > 0);
        if (!hasAny) {
          issues.push({
            code: "missing_required_field",
            severity: "warning",
            message: zh
              ? `@${entry.entryType}{${entry.citekey}} 缺少必填字段：${group.join(" 或 ")}。`
              : `@${entry.entryType}{${entry.citekey}} is missing required field: ${group.join(" or ")}.`,
            line: entry.startLine,
            citekey: entry.citekey,
          });
        }
      }
    }

    // 3. Duplicate DOI
    const normDoi = normalizeDoi(entry.fields.doi?.value);
    if (normDoi) {
      const prev = seenDois.get(normDoi);
      if (prev) {
        issues.push({
          code: "duplicate_doi",
          severity: "warning",
          message: zh
            ? `DOI “${normDoi}” 已被 “${prev.citekey}”（第 ${prev.line} 行）使用。`
            : `Duplicate DOI "${normDoi}" already used by "${prev.citekey}" (line ${prev.line}).`,
          line: entry.fields.doi.line,
          citekey: entry.citekey,
        });
      } else {
        seenDois.set(normDoi, { citekey: entry.citekey, line: entry.fields.doi.line });
      }
    }

    // 4. Near-duplicate title
    const titleVal = entry.fields.title?.value;
    if (titleVal && stripLatex(titleVal).length >= 12) {
      const norm = stripLatex(titleVal);
      for (const prev of titleRecords) {
        if (prev.norm === norm || titleSimilarity(prev.title, titleVal) >= 0.88) {
          issues.push({
            code: "near_duplicate_title",
            severity: "warning",
            message: zh
              ? `标题与 “${prev.citekey}”（第 ${prev.line} 行）近乎重复。`
              : `Near-duplicate title matching "${prev.citekey}" (line ${prev.line}).`,
            line: entry.fields.title.line,
            citekey: entry.citekey,
          });
          break;
        }
      }
      titleRecords.push({ citekey: entry.citekey, title: titleVal, norm, line: entry.fields.title.line });
    }

    // 5. Placeholder & invalid year checks
    for (const f of entry.fieldList) {
      if (PLACEHOLDER_RE.test(f.value)) {
        issues.push({
          code: "placeholder_value",
          severity: "warning",
          message: zh
            ? `“${entry.citekey}” 中的字段 “${f.name}” 疑似占位符：“${f.value}”。`
            : `Field "${f.name}" in "${entry.citekey}" looks like a placeholder: "${f.value}".`,
          line: f.line,
          citekey: entry.citekey,
        });
      }
    }

    if (entry.fields.year) {
      const yr = parseYear(entry.fields.year.value);
      const maxReasonableYear = new Date().getFullYear() + 2;
      if (!yr || yr < 1600 || yr > maxReasonableYear) {
        issues.push({
          code: "invalid_year",
          severity: "warning",
          message: zh
            ? `“${entry.citekey}” 中的年份 “${entry.fields.year.value}” 可疑或无效。`
            : `Suspicious or invalid year "${entry.fields.year.value}" in "${entry.citekey}".`,
          line: entry.fields.year.line,
          citekey: entry.citekey,
        });
      }
    }
  }

  return issues;
}

/**
 * Extracts cited keys from LaTeX \cite{...}, \citep{...}, \citet{...}, \autocite{...}, etc.
 */
export function extractCitedKeysFromTex(texContent: string): Set<string> {
  const keys = new Set<string>();
  // Remove TeX line comments
  const noComments = texContent.replace(/(^|[^\\])%.*$/gm, "$1");
  const citeRe = /\\(?:[a-zA-Z]*cite[a-zA-Z]*\*?)(?:\[[^\]]*\])*\{([^}]+)\}/g;
  let m: RegExpExecArray | null;
  while ((m = citeRe.exec(noComments)) !== null) {
    for (const rawKey of m[1].split(",")) {
      const k = rawKey.trim();
      if (k) keys.add(k);
    }
  }
  return keys;
}

export function checkTexCiteCrossRef(
  entries: BibEntry[],
  citedKeys: Set<string>
): { unusedInBib: BibEntry[]; missingFromBib: string[] } {
  const bibKeySet = new Set(entries.map((e) => e.citekey));
  const unusedInBib = entries.filter((e) => e.citekey && !citedKeys.has(e.citekey));
  const missingFromBib = [...citedKeys].filter((k) => !bibKeySet.has(k));
  return { unusedInBib, missingFromBib };
}
