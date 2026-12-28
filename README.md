# CiteCheck for BibTeX

**Language / 语言**: English | [简体中文](./README.zh-CN.md)

**Verify BibTeX references before you submit.** Catch hallucinated DOIs, metadata mismatches, retracted papers, and outdated arXiv preprints inside VS Code & Cursor — without uploading your manuscript.

[**Unlock Pro — $15 one-time**](https://www.creem.io/payment/prod_2HmM85AaBdc7B5iLs4me6K?utm_source=github) · [Product page](https://draftledger.store/products/citecheck-bibtex?utm_source=github) · [Privacy](https://draftledger.store/privacy/citecheck-bibtex?utm_source=github)

![CiteCheck for BibTeX — DOI verification, retraction flags, and backup-first fixes](https://raw.githubusercontent.com/hakuitachi/citecheck-bibtex/main/docs/images/01-cover.png)

## Free vs. Pro

| Feature | Free | Pro ($15 one-time) |
|---|---|---|
| Local `.bib` hygiene checks | Unlimited | Unlimited |
| Online DOI verification (Crossref) | First 30 entries per file | Unlimited |
| Workspace scan, OpenAlex, retractions, arXiv upgrades, safe fix, report export | — | Included |

## Why CiteCheck for BibTeX?

CiteCheck combines **offline BibTeX lint** with **Crossref/OpenAlex DOI verification inside VS Code & Cursor**.

AI assistants and copy-pasted citations frequently introduce broken DOIs, wrong publication years, mismatched titles, or preprints that have long been published in peer-reviewed journals. CiteCheck checks your `.bib` files against **Crossref** and **OpenAlex**, surfaces actionable diagnostics with evidence links in the VS Code Problems panel, and never silently drops entries when applying fixes.

## Visual Walkthrough

| Live Diagnostics & Problems Panel | Retraction & arXiv-to-Published Alerts |
|---|---|
| ![Diagnostics](https://raw.githubusercontent.com/hakuitachi/citecheck-bibtex/main/docs/images/02-diagnostics.png) | ![Retraction and arXiv](https://raw.githubusercontent.com/hakuitachi/citecheck-bibtex/main/docs/images/03-retraction-arxiv.png) |

| Backup-First Safe One-Click Fix & Exportable Report |
|---|
| ![Safe Fix and Report](https://raw.githubusercontent.com/hakuitachi/citecheck-bibtex/main/docs/images/04-safe-fix-report.png) |

## Free vs. Pro

| Feature | Free | Pro ($15 one-time via Creem) |
|---|---|---|
| Lossless `.bib` local hygiene (duplicate citekeys, duplicate DOIs, near-duplicate titles, missing required fields, bad citekeys, unbalanced braces, placeholder checks) | Unlimited | Unlimited |
| Online DOI / bibliographic verification via Crossref | First 30 entries per active `.bib` file | Unlimited |
| Multi-source Crossref + OpenAlex corroboration | — | Included |
| Workspace-wide scan across all `.bib` files | — | Included |
| Retraction & withdrawal alerts (Crossref + OpenAlex `is_retracted`) | — | Included |
| arXiv preprint → published venue upgrade detection | — | Included |
| **Backup-first Safe One-Click Fix** (writes timestamped `.citecheck-backup-*` & verifies 0 entries lost) | — | Included |
| Export verification report (Markdown & JSON) | — | Included |

Pro is a **Bring-Your-Own-License (BYOL)** one-time $15 purchase billed outside the VS Code Marketplace via [Creem checkout](https://www.creem.io/payment/prod_2HmM85AaBdc7B5iLs4me6K?utm_source=github). After purchase, run `CiteCheck: Activate Pro License` and paste the license key from your Creem receipt. Free features remain free forever.

## Install

### From Open VSX (Cursor, VSCodium, Windsurf, and other editors that use Open VSX)

CiteCheck for BibTeX is published on [Open VSX](https://open-vsx.org/extension/draftledger/citecheck-bibtex):

1. Open the Extensions view (`Ctrl+Shift+X` / `Cmd+Shift+X`).
2. Search for **CiteCheck for BibTeX** or `draftledger.citecheck-bibtex`, and click **Install**.

### From a .vsix file (VS Code)

VS Code installs extensions from the Microsoft Marketplace, where CiteCheck for BibTeX is not listed. Install the current `.vsix` from Open VSX instead:

1. Open the [Open VSX listing](https://open-vsx.org/extension/draftledger/citecheck-bibtex) and download the `.vsix` file of the latest version.
2. In VS Code, open the Command Palette (`Ctrl+Shift+P` / `Cmd+Shift+P`), run `Extensions: Install from VSIX...`, and select the downloaded file.
3. Or run `code --install-extension <downloaded-file>.vsix` in a terminal.

## Commands

Open the Command Palette (`Ctrl+Shift+P` / `Cmd+Shift+P`):

- `CiteCheck: Open Getting Started Walkthrough`
- `CiteCheck: Verify Current .bib File`
- `CiteCheck: Verify All Workspace .bib Files (Pro)`
- `CiteCheck: Safe Fix .bib (Backup First, Pro)`
- `CiteCheck: Export Verification Report (Pro)`
- `CiteCheck: Unlock Pro ($15)` — opens the Creem checkout
- `CiteCheck: Activate Pro License`
- `CiteCheck: Check License Status`
- `CiteCheck: Deactivate Pro License on This Device`

## Privacy & Data Handling

- **No manuscript text is ever uploaded.**
- Online verification sends only individual citation DOIs, titles, and first-author names to public academic APIs (**Crossref** and **OpenAlex**).
- Pro license activation/validation sends only your license key and a non-identifying device label (e.g., `VS Code (hostname)`) to **Creem** (`/v1/client/licenses/*`). Your license key is stored in VS Code's encrypted `SecretStorage`.
- No analytics, telemetry, or tracking beacons.
- Full privacy policy: [https://draftledger.store/privacy/citecheck-bibtex?utm_source=github](https://draftledger.store/privacy/citecheck-bibtex?utm_source=github).

## Note on Verification Accuracy

Automated bibliographic matching relies on publisher metadata in Crossref and OpenAlex, which can occasionally have gaps or delays. Always confirm flagged entries via the provided evidence links before finalizing your bibliography.

---

**Related Academic Tools & Resources**
- Product Page: [Draft & Ledger — CiteCheck for BibTeX](https://draftledger.store/products/citecheck-bibtex?utm_source=github)
- Companion Extension: [LaTeX Preflight](https://github.com/hakuitachi/latex-preflight) (double-blind anonymization & venue submission check)
- Free Web Academic Micro-Tools: [CiteFlow Web Hub](https://citeflow-web-hub.vercel.app)
- Built by the team behind [AutoResearch](https://autoresearch.me) and [Draft & Ledger](https://draftledger.store/?utm_source=github).

## Tutorial

How to check a BibTeX file for retracted papers before you submit, with a synthetic example and what the free tier does and does not report: [CiteCheck tutorial](https://gist.github.com/hakuitachi/b0bf54083db74b1cf77f1b96fb97d0e3).

## Other steps before you submit

CiteCheck for BibTeX covers the reference list. Two companion extensions cover the other submission steps. They are separate installs.

- [Booktabs Studio](https://open-vsx.org/extension/draftledger/booktabs-studio?utm_source=github) turns CSV, Markdown, and JSON experiment logs into publication-grade booktabs tables.
- [LaTeX Preflight](https://open-vsx.org/extension/draftledger/latex-preflight?utm_source=github) checks the manuscript for broken cross-references, missing figures, and leftover TODOs.
