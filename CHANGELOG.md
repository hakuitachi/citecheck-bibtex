# Changelog

## 0.1.11 (2027-01-02)

- Added Simplified Chinese (`zh-cn`) UI localization following editor language (commands, diagnostics, check summary, walkthrough, report export, and Creem Pro license activation prompts), while keeping English as the default.
- Refreshed store README above-the-fold layout, removed the duplicate Free vs. Pro table, and added a live VSCodium run screenshot on a synthetic `.bib` file.
- Fixed relative import paths in `test/unit.test.ts` so `npm run typecheck` passes cleanly alongside 16/16 unit and i18n tests.

## 0.1.10 (2026-12-28)

- README links the tutorial published on 2026-12-28: how to check a BibTeX file for retracted papers.
- README installation instructions no longer point to the old 0.1.0 VSIX on GitHub Releases. They lead with Open VSX for Cursor, VSCodium, and Windsurf, and explain installing the current VSIX from Open VSX in VS Code.

## 0.1.9 (2026-12-27)

- Store description and keywords now name BibTeX citation checking, .bib files, and fabricated citations more directly. Extension ID is unchanged.

## 0.1.8 (2026-12-27)

- Free tier: entries whose metadata matched are now labeled "metadata matched" instead of "verified", and the output, notification, and status bar state that retractions were not checked on the Free tier. Retraction detection remains a Pro feature.
- Fixed singular/plural wording such as "1 local hygiene issue".

## 0.1.3 (2026-12-27)

- Added a four-step Getting Started walkthrough (open a `.bib` file, run the first verification, review Pro capabilities, unlock Pro). It opens only from the Welcome/Walkthrough panel or `CiteCheck: Open Getting Started Walkthrough`, never on startup.
- Free-tier limit prompt now says how many entries are still unchecked, with `Unlock Pro ($15)`.
- Check results are written to the CiteCheck output panel and end with one short Pro line.

## 0.1.2 (2026-12-27)

- Store README now leads with the demo image, a Free vs. Pro ($15 one-time) comparison, and an Unlock Pro checkout link.
- Command Palette adds `CiteCheck: Unlock Pro ($15)`, which opens the Creem checkout.
- Pro prompts use an `Unlock Pro ($15)` action. Free status-bar click offers the same checkout, only when clicked.

## 0.1.1 (2026-12-26)

- New distinct vector icon (citation card with verification shield and checkmark).
- Store and README visuals refreshed; no functional changes.

## 0.1.0 (2026-12-25)

- Initial MVP release of CiteCheck for BibTeX.
- Lossless BibTeX parser preserving raw text and exact offsets.
- Free local hygiene diagnostics: duplicate citekeys, duplicate DOIs, near-duplicate titles, missing required fields, citekey hygiene, unbalanced braces, and placeholder checks.
- Free online Crossref verification for the first 30 entries in the active `.bib` file.
- Pro features (Creem License Key): unlimited & workspace-wide scan, OpenAlex multi-source corroboration, retraction detection, arXiv preprint to published version upgrade suggestions, backup-first safe one-click fix, and Markdown/JSON report export.
