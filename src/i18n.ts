/**
 * Runtime localization support for the CiteCheck UI.
 *
 * English is the default UI language; Simplified Chinese (zh-cn) is the only
 * additional locale. The active locale is resolved once from
 * vscode.env.language in extension.ts activate() and stored here so every
 * module can pick localized strings without importing vscode, which keeps
 * all of them unit-testable under plain Node.
 */

export type Locale = "en" | "zh-cn";

/**
 * Maps an editor language tag to a supported UI locale.
 * zh, zh-cn, zh-hans, and zh-sg (case-insensitive, dash or underscore
 * separated) resolve to Simplified Chinese; everything else stays English.
 */
export function resolveLocale(lang?: string): Locale {
  if (!lang) {
    return "en";
  }
  const normalized = lang.toLowerCase().replace(/_/g, "-");
  if (
    normalized === "zh" ||
    normalized.startsWith("zh-cn") ||
    normalized.startsWith("zh-hans") ||
    normalized.startsWith("zh-sg")
  ) {
    return "zh-cn";
  }
  return "en";
}

let runtimeLocale: Locale = "en";

/** Locale used for UI strings when no explicit locale is passed. */
export function getRuntimeLocale(): Locale {
  return runtimeLocale;
}

/** Called once from extension.ts activate() with the resolved vscode.env.language. */
export function setRuntimeLocale(locale: Locale): void {
  runtimeLocale = locale;
}

/** True when the effective locale (explicit or runtime) is Simplified Chinese. */
export function isZhCn(locale?: Locale): boolean {
  return (locale ?? runtimeLocale) === "zh-cn";
}

/** Picks between the English and Simplified Chinese variant of a string. */
export function pick(locale: Locale | undefined, en: string, zhCn: string): string {
  return (locale ?? runtimeLocale) === "zh-cn" ? zhCn : en;
}

/** Runtime-locale picker for call sites that never take an explicit locale. */
export function t(en: string, zhCn: string): string {
  return pick(undefined, en, zhCn);
}
