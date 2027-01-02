import { Locale, isZhCn } from "../i18n";

export interface BibField {
  name: string; // normalized lowercase
  rawName: string;
  value: string; // unbraced/unquoted cleaned value
  rawValue: string; // original raw text of the value
  startOffset: number;
  endOffset: number;
  line: number; // 1-based
}

export interface BibEntry {
  entryType: string; // normalized lowercase (e.g. "article", "inproceedings")
  rawEntryType: string;
  citekey: string;
  fields: Record<string, BibField>;
  fieldList: BibField[];
  rawText: string;
  startOffset: number;
  endOffset: number;
  startLine: number; // 1-based
  endLine: number; // 1-based
  citekeyLine: number; // 1-based
  malformed?: boolean;
  parseError?: string;
}

export interface ParseResult {
  entries: BibEntry[];
  syntaxIssues: Array<{
    message: string;
    line: number;
    offset: number;
    citekey?: string;
  }>;
}

function buildLineStarts(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\n") {
      starts.push(i + 1);
    }
  }
  return starts;
}

function offsetToLine(lineStarts: number[], offset: number): number {
  let lo = 0;
  let hi = lineStarts.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lineStarts[mid] <= offset) {
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return Math.max(1, hi + 1);
}

function cleanBibValue(raw: string): string {
  const trimmed = raw.trim();
  // Remove outer balanced {...} or "..."
  let inner = trimmed;
  if (
    (inner.startsWith("{") && inner.endsWith("}")) ||
    (inner.startsWith('"') && inner.endsWith('"'))
  ) {
    inner = inner.slice(1, -1);
  }
  // Collapse whitespace
  return inner.replace(/\s+/g, " ").trim();
}

/**
 * Lossless BibTeX parser that preserves exact raw entry text, character offsets,
 * and line numbers so downstream safe fixes never drop or corrupt entries.
 */
export function parseBibTeX(input: string, locale?: Locale): ParseResult {
  const zh = isZhCn(locale);
  const lineStarts = buildLineStarts(input);
  const entries: BibEntry[] = [];
  const syntaxIssues: ParseResult["syntaxIssues"] = [];
  const len = input.length;
  let i = 0;

  while (i < len) {
    // Skip comments and non-entry text until '@'
    if (input[i] === "%") {
      while (i < len && input[i] !== "\n") i++;
      continue;
    }
    if (input[i] !== "@") {
      i++;
      continue;
    }

    const entryStart = i;
    const startLine = offsetToLine(lineStarts, entryStart);
    i++; // consume '@'

    // Read entry type
    const typeStart = i;
    while (i < len && /[A-Za-z0-9_-]/.test(input[i])) i++;
    const rawEntryType = input.slice(typeStart, i);
    const entryType = rawEntryType.toLowerCase();

    if (!entryType) {
      continue;
    }

    // Skip whitespace before opening delimiter
    while (i < len && /\s/.test(input[i])) i++;
    if (i >= len || (input[i] !== "{" && input[i] !== "(")) {
      syntaxIssues.push({
        message: zh ? `在 @${rawEntryType} 后应为 '{' 或 '('` : `Expected '{' or '(' after @${rawEntryType}`,
        line: startLine,
        offset: entryStart,
      });
      continue;
    }

    const openDelim = input[i];
    const closeDelim = openDelim === "{" ? "}" : ")";
    i++; // consume openDelim

    // Find matching closing delimiter while respecting nested braces and quotes
    let depth = 1;
    let inQuotes = false;
    const bodyStart = i;
    let scan = i;
    while (scan < len && depth > 0) {
      const ch = input[scan];
      if (ch === "\\" && scan + 1 < len) {
        scan += 2;
        continue;
      }
      if (ch === '"' && depth === 1) {
        inQuotes = !inQuotes;
      } else if (!inQuotes) {
        if (ch === openDelim) depth++;
        else if (ch === closeDelim) depth--;
      }
      scan++;
    }

    const malformed = depth !== 0;
    const entryEnd = malformed ? len : scan;
    const bodyEnd = malformed ? len : scan - 1;
    const endLine = offsetToLine(lineStarts, Math.max(entryStart, entryEnd - 1));
    const rawText = input.slice(entryStart, entryEnd);

    // Skip @comment, @preamble, @string from bibliographic entries
    if (entryType === "comment" || entryType === "preamble" || entryType === "string") {
      i = entryEnd;
      continue;
    }

    // Parse citekey and fields inside bodyStart..bodyEnd
    let p = bodyStart;
    while (p < bodyEnd && /\s/.test(input[p])) p++;
    const keyStart = p;
    while (p < bodyEnd && input[p] !== "," && input[p] !== "\n" && input[p] !== closeDelim) {
      p++;
    }
    const citekey = input.slice(keyStart, p).trim();
    const citekeyLine = offsetToLine(lineStarts, keyStart);

    if (malformed) {
      syntaxIssues.push({
        message: zh
          ? `@${rawEntryType}{${citekey || "?"}} 的花括号/圆括号不匹配`
          : `Unbalanced braces/parentheses in @${rawEntryType}{${citekey || "?"}}`,
        line: startLine,
        offset: entryStart,
        citekey,
      });
    }

    // Skip comma after citekey
    if (p < bodyEnd && input[p] === ",") {
      p++;
    }

    const fields: Record<string, BibField> = {};
    const fieldList: BibField[] = [];

    // Parse key = value pairs
    while (p < bodyEnd) {
      while (p < bodyEnd && (/[\s,]/.test(input[p]) || input[p] === "%")) {
        if (input[p] === "%") {
          while (p < bodyEnd && input[p] !== "\n") p++;
        } else {
          p++;
        }
      }
      if (p >= bodyEnd) break;

      const fieldStart = p;
      const fieldLine = offsetToLine(lineStarts, fieldStart);
      const nameStart = p;
      while (p < bodyEnd && /[A-Za-z0-9_:-]/.test(input[p])) p++;
      const rawName = input.slice(nameStart, p);
      if (!rawName) {
        // Advance to next line/comma to avoid infinite loop on malformed text
        while (p < bodyEnd && input[p] !== "," && input[p] !== "\n") p++;
        if (p < bodyEnd) p++;
        continue;
      }

      while (p < bodyEnd && /\s/.test(input[p])) p++;
      if (p >= bodyEnd || input[p] !== "=") {
        // Not a valid field assignment
        while (p < bodyEnd && input[p] !== "," && input[p] !== "\n") p++;
        if (p < bodyEnd) p++;
        continue;
      }
      p++; // consume '='
      while (p < bodyEnd && /\s/.test(input[p])) p++;

      const valStart = p;
      // Read value (may be concatenated with '#')
      let braceDepth = 0;
      let valInQuotes = false;
      while (p < bodyEnd) {
        const ch = input[p];
        if (ch === "\\" && p + 1 < bodyEnd) {
          p += 2;
          continue;
        }
        if (ch === '"' && braceDepth === 0) {
          valInQuotes = !valInQuotes;
          p++;
          continue;
        }
        if (!valInQuotes) {
          if (ch === "{") {
            braceDepth++;
          } else if (ch === "}") {
            if (braceDepth > 0) braceDepth--;
          } else if (ch === "," && braceDepth === 0) {
            break;
          }
        }
        p++;
      }

      const valEnd = p;
      const rawValue = input.slice(valStart, valEnd).trim();
      const fieldName = rawName.toLowerCase();
      const field: BibField = {
        name: fieldName,
        rawName,
        value: cleanBibValue(rawValue),
        rawValue,
        startOffset: fieldStart,
        endOffset: valEnd,
        line: fieldLine,
      };
      fields[fieldName] = field;
      fieldList.push(field);

      if (p < bodyEnd && input[p] === ",") {
        p++;
      }
    }

    entries.push({
      entryType,
      rawEntryType,
      citekey,
      fields,
      fieldList,
      rawText,
      startOffset: entryStart,
      endOffset: entryEnd,
      startLine,
      endLine,
      citekeyLine,
      malformed,
      parseError: malformed ? "Unbalanced braces" : undefined,
    });

    i = entryEnd;
  }

  return { entries, syntaxIssues };
}
