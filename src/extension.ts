import * as vscode from "vscode";
import * as os from "os";
import * as path from "path";
import * as fs from "fs/promises";
import { parseBibTeX } from "./bibtex/parser";
import { runLocalHygiene, HygieneIssue } from "./bibtex/hygiene";
import { verifyEntries, VerificationResult, FREE_ONLINE_LIMIT } from "./verify/verifier";
import { applySafeFixToFile, EntryFixPlan } from "./fixer/safeFixer";
import {
  buildReport,
  FileScanReport,
  formatReportJson,
  formatReportMarkdown,
} from "./report/exporter";
import { finishedSummary, formatCheckOutput, freeLimitPrompt } from "./report/checkSummary";
import { LicenseManager, LicenseConfig } from "./license/licenseManager";

let diagnosticCollection: vscode.DiagnosticCollection;
const ONBOARDING_SEEN_KEY = "citecheck.onboarding.seen";
let showFirstInstallHint = false;
let statusBarItem: vscode.StatusBarItem;
let outputChannel: vscode.OutputChannel;
let licenseManager: LicenseManager;
const lastScanByUri = new Map<string, FileScanReport>();

function getExtensionConfig(): {
  contactEmail: string;
  checkoutUrl: string;
  licenseConfig: LicenseConfig;
} {
  const cfg = vscode.workspace.getConfiguration("citecheck");
  return {
    contactEmail: cfg.get<string>("contactEmail", ""),
    checkoutUrl: cfg.get<string>("creem.checkoutUrl", "https://www.creem.io/payment/prod_2HmM85AaBdc7B5iLs4me6K"),
    licenseConfig: {
      expectedProductId: cfg.get<string>("creem.productId", "prod_2HmM85AaBdc7B5iLs4me6K"),
      apiBaseUrl: cfg.get<string>("creem.apiBaseUrl", "https://api.creem.io"),
      allowLocalTestLicense: cfg.get<boolean>("dev.allowLocalTestLicense", false),
      instanceName: `VS Code (${os.hostname()})`,
    },
  };
}

function toDiagnostics(
  doc: vscode.TextDocument,
  hygieneIssues: HygieneIssue[],
  verificationResults: VerificationResult[]
): vscode.Diagnostic[] {
  const diags: vscode.Diagnostic[] = [];

  for (const h of hygieneIssues) {
    const lineIdx = Math.max(0, Math.min(doc.lineCount - 1, h.line - 1));
    const range = doc.lineAt(lineIdx).range;
    const sev =
      h.severity === "error"
        ? vscode.DiagnosticSeverity.Error
        : h.severity === "warning"
          ? vscode.DiagnosticSeverity.Warning
          : vscode.DiagnosticSeverity.Information;
    const d = new vscode.Diagnostic(range, `[CiteCheck] ${h.message}`, sev);
    d.source = "CiteCheck";
    d.code = h.code;
    diags.push(d);
  }

  for (const r of verificationResults) {
    if (r.status === "verified") continue;
    const lineIdx = Math.max(0, Math.min(doc.lineCount - 1, r.line - 1));
    const range = doc.lineAt(lineIdx).range;
    let sev = vscode.DiagnosticSeverity.Warning;
    if (r.status === "retracted" || r.status === "suspected_hallucination") {
      sev = vscode.DiagnosticSeverity.Error;
    } else if (r.status === "skipped_free_limit" || r.status === "arxiv_published_available") {
      sev = vscode.DiagnosticSeverity.Information;
    }
    const evidenceSuffix = r.evidenceUrls.length > 0 ? ` (${r.evidenceUrls[0]})` : "";
    const d = new vscode.Diagnostic(range, `[CiteCheck] ${r.message}${evidenceSuffix}`, sev);
    d.source = "CiteCheck";
    d.code = r.status;
    diags.push(d);
  }

  return diags;
}

function refreshLocalHygiene(doc: vscode.TextDocument): void {
  if (!doc.fileName.toLowerCase().endsWith(".bib")) return;
  const parsed = parseBibTeX(doc.getText());
  const hygiene = runLocalHygiene(parsed);
  const existing = lastScanByUri.get(doc.uri.toString());
  const verResults = existing?.verificationResults ?? [];
  diagnosticCollection.set(doc.uri, toDiagnostics(doc, hygiene, verResults));
}

async function updateStatusBar(isPro: boolean, summaryText?: string): Promise<void> {
  if (!isPro && !summaryText && showFirstInstallHint) {
    statusBarItem.text = "$(mortar-board) CiteCheck: Quick Start";
    statusBarItem.tooltip = "New to CiteCheck for BibTeX? Click to open the 4-step Getting Started guide.";
    statusBarItem.command = "citecheck.openWalkthrough";
    statusBarItem.show();
    return;
  }
  if (isPro || summaryText) {
    showFirstInstallHint = false;
  }
  const badge = isPro ? "$(verified-filled) CiteCheck Pro" : "$(book) CiteCheck Free · Unlock Pro ($15)";
  statusBarItem.text = summaryText ? `${badge}: ${summaryText}` : badge;
  statusBarItem.tooltip = isPro
    ? "CiteCheck for BibTeX Pro active — click to check license status"
    : "CiteCheck for BibTeX Free (first 30 online checks/file). Retractions are not checked on the Free tier — click for Unlock Pro ($15)";
  statusBarItem.command = isPro ? "citecheck.checkLicenseStatus" : "citecheck.statusBarAction";
  statusBarItem.show();
}

function checkoutUrlWithSource(): string {
  const { checkoutUrl } = getExtensionConfig();
  return checkoutUrl.includes("?")
    ? `${checkoutUrl}&utm_source=vscode&utm_medium=extension`
    : `${checkoutUrl}?utm_source=vscode&utm_medium=extension`;
}

async function openProCheckout(): Promise<void> {
  await vscode.env.openExternal(vscode.Uri.parse(checkoutUrlWithSource()));
}

async function promptUpgradeToPro(featureName: string): Promise<void> {
  const choice = await vscode.window.showInformationMessage(
    `${featureName} is a CiteCheck Pro feature ($15 one-time via Creem, unlocks unlimited workspace scans, OpenAlex multi-source corroboration, retraction alerts, arXiv published upgrades, backup-first safe fix, and Markdown/JSON report export).`,
    "Unlock Pro ($15)",
    "Enter License Key"
  );
  if (choice === "Unlock Pro ($15)") {
    await openProCheckout();
  } else if (choice === "Enter License Key") {
    await vscode.commands.executeCommand("citecheck.activateLicense");
  }
}

async function scanSingleDocument(
  doc: vscode.TextDocument,
  isPro: boolean,
  progress?: vscode.Progress<{ message?: string; increment?: number }>
): Promise<FileScanReport> {
  const parsed = parseBibTeX(doc.getText());
  const hygieneIssues = runLocalHygiene(parsed);
  const { contactEmail } = getExtensionConfig();

  const { results, checkedOnlineCount, skippedFreeCount } = await verifyEntries(parsed.entries, {
    isPro,
    contactEmail,
    onProgress: (completed, total, citekey) => {
      progress?.report({ message: `Checking ${completed}/${total}: ${citekey}` });
    },
  });

  const fileReport: FileScanReport = {
    filePath: doc.uri.fsPath,
    totalEntries: parsed.entries.length,
    checkedOnlineCount,
    skippedFreeCount,
    hygieneIssues,
    verificationResults: results,
  };

  lastScanByUri.set(doc.uri.toString(), fileReport);
  diagnosticCollection.set(doc.uri, toDiagnostics(doc, hygieneIssues, results));
  return fileReport;
}



const WORKSPACE_EXCLUDE = "**/{node_modules,.git,dist,build,out,bundle,.venv,__pycache__,.next,target}/**";

async function resolveBibDocument(): Promise<vscode.TextDocument | undefined> {
  const active = vscode.window.activeTextEditor?.document;
  if (active && active.fileName.toLowerCase().endsWith(".bib")) {
    return active;
  }
  const files = await vscode.workspace.findFiles("**/*.bib", WORKSPACE_EXCLUDE, 50);
  if (files.length === 0) {
    vscode.window.showWarningMessage("CiteCheck: No .bib file found in workspace. Open a .bib file first to verify references.");
    return undefined;
  }
  let targetUri = files[0];
  if (files.length > 1) {
    const picked = await vscode.window.showQuickPick(
      files.map((u) => ({ label: vscode.workspace.asRelativePath(u), uri: u })),
      { placeHolder: "Select a .bib file to verify with CiteCheck" }
    );
    if (!picked) return undefined;
    targetUri = picked.uri;
  }
  const doc = await vscode.workspace.openTextDocument(targetUri);
  await vscode.window.showTextDocument(doc, { preview: false });
  return doc;
}

async function openSiblingTool(
  extensionId: string,
  runCommand: string,
  listingQuery: string
): Promise<void> {
  const installed = vscode.extensions.getExtension(extensionId);
  if (installed) {
    if (!installed.isActive) {
      await installed.activate();
    }
    await vscode.commands.executeCommand(runCommand);
    return;
  }
  // User-initiated only. Show the listing inside the editor; no popup.
  await vscode.commands.executeCommand("workbench.extensions.search", listingQuery);
}

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  diagnosticCollection = vscode.languages.createDiagnosticCollection("citecheck");
  statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  outputChannel = vscode.window.createOutputChannel("CiteCheck");
  statusBarItem.command = "citecheck.checkLicenseStatus";

  licenseManager = new LicenseManager({
    secrets: context.secrets,
    state: context.globalState,
    getConfig: () => getExtensionConfig().licenseConfig,
  });

  context.subscriptions.push(diagnosticCollection, statusBarItem, outputChannel);

  // One-time passive first-install status bar hint (never reappears on restarts/updates)
  if (!context.globalState.get<boolean>(ONBOARDING_SEEN_KEY)) {
    showFirstInstallHint = true;
    await context.globalState.update(ONBOARDING_SEEN_KEY, true);
  }
  // Check cached/online license status once at startup (24h throttled)
  const startupStatus = await licenseManager.checkStatus(false);
  await updateStatusBar(startupStatus.isPro);

  // Run instant local hygiene when opening or saving .bib files
  context.subscriptions.push(
    vscode.workspace.onDidOpenTextDocument((doc) => refreshLocalHygiene(doc)),
    vscode.workspace.onDidSaveTextDocument((doc) => refreshLocalHygiene(doc))
  );
  for (const doc of vscode.workspace.textDocuments) {
    refreshLocalHygiene(doc);
  }

  // Command 1: Verify Current .bib File (Free up to 30 entries; Pro unlimited)
  context.subscriptions.push(
    vscode.commands.registerCommand("citecheck.verifyCurrentFile", async () => {
      const resolvedDoc = await resolveBibDocument();
      if (!resolvedDoc) {
        return;
      }
      const editor = { document: resolvedDoc };

      const lic = await licenseManager.checkStatus(false);
      await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: `CiteCheck: Verifying ${path.basename(editor.document.fileName)}...`,
          cancellable: false,
        },
        async (progress) => {
          const report = await scanSingleDocument(editor.document, lic.isPro, progress);
          const verified = report.verificationResults.filter((r) => r.status === "verified").length;
          const issues = report.verificationResults.filter(
            (r) => r.status !== "verified" && r.status !== "skipped_free_limit"
          ).length;

          await updateStatusBar(lic.isPro, `${verified} ${lic.isPro ? "ok" : "metadata matched"}, ${issues} flagged`);

          const counts = {
            fileName: path.basename(editor.document.fileName),
            totalEntries: report.totalEntries,
            checkedOnlineCount: report.checkedOnlineCount,
            skippedFreeCount: report.skippedFreeCount,
            verified,
            flagged: issues,
            hygieneIssues: report.hygieneIssues.length,
            isPro: lic.isPro,
          };
          outputChannel.appendLine(formatCheckOutput(counts));
          outputChannel.appendLine("");
          outputChannel.show(true);

          if (report.skippedFreeCount > 0) {
            const action = await vscode.window.showInformationMessage(
              freeLimitPrompt(counts),
              "Unlock Pro ($15)",
              "Enter License Key"
            );
            if (action === "Unlock Pro ($15)") {
              await openProCheckout();
            } else if (action === "Enter License Key") {
              await vscode.commands.executeCommand("citecheck.activateLicense");
            }
          } else {
            vscode.window.showInformationMessage(
              finishedSummary(counts)
            );
          }
        }
      );
    })
  );

  // Command 2: Verify All Workspace .bib Files (Pro)
  context.subscriptions.push(
    vscode.commands.registerCommand("citecheck.verifyWorkspace", async () => {
      const lic = await licenseManager.checkStatus(false);
      if (!lic.isPro) {
        await promptUpgradeToPro("Workspace-wide .bib scanning");
        return;
      }

      const bibFiles = await vscode.workspace.findFiles("**/*.bib", "**/node_modules/**");
      if (bibFiles.length === 0) {
        vscode.window.showInformationMessage("CiteCheck: No .bib files found in workspace.");
        return;
      }

      await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: `CiteCheck Pro: Scanning ${bibFiles.length} .bib ${bibFiles.length === 1 ? "file" : "files"}...`,
          cancellable: false,
        },
        async (progress) => {
          let totalEntries = 0;
          let totalFlagged = 0;
          for (const uri of bibFiles) {
            const doc = await vscode.workspace.openTextDocument(uri);
            const r = await scanSingleDocument(doc, true, progress);
            totalEntries += r.totalEntries;
            totalFlagged += r.verificationResults.filter((x) => x.status !== "verified").length;
          }
          await updateStatusBar(true, `${bibFiles.length} files, ${totalFlagged} flagged`);
          outputChannel.appendLine(
            `CiteCheck Pro scanned ${bibFiles.length} ${bibFiles.length === 1 ? "file" : "files"} (${totalEntries} entries, ${totalFlagged} flagged). See Problems panel.`
          );
          outputChannel.appendLine(
            "CiteCheck Pro: unlimited entries, workspace scan, retraction checks, safe fix, and report export are active."
          );
          outputChannel.appendLine("");
          outputChannel.show(true);
          vscode.window.showInformationMessage(
            `CiteCheck Pro scanned ${bibFiles.length} ${bibFiles.length === 1 ? "file" : "files"} (${totalEntries} entries, ${totalFlagged} flagged). See Problems panel.`
          );
        }
      );
    })
  );

  // Command 3: Safe Fix .bib (Backup First, Pro)
  context.subscriptions.push(
    vscode.commands.registerCommand("citecheck.safeFixCurrentFile", async () => {
      const lic = await licenseManager.checkStatus(false);
      if (!lic.isPro) {
        await promptUpgradeToPro("Backup-first Safe One-Click Fix");
        return;
      }

      const editor = vscode.window.activeTextEditor;
      if (!editor || !editor.document.fileName.toLowerCase().endsWith(".bib")) {
        vscode.window.showWarningMessage("CiteCheck: Open a .bib file first.");
        return;
      }

      if (editor.document.isDirty) {
        await editor.document.save();
      }

      let scan = lastScanByUri.get(editor.document.uri.toString());
      if (!scan) {
        scan = await scanSingleDocument(editor.document, true);
      }

      const plans: EntryFixPlan[] = scan.verificationResults
        .filter((r) => r.suggestedFixes && r.suggestedFixes.length > 0)
        .map((r) => ({ citekey: r.citekey, fixes: r.suggestedFixes! }));

      if (plans.length === 0) {
        vscode.window.showInformationMessage("CiteCheck Pro: No automatic field fixes available for this file.");
        return;
      }

      const confirm = await vscode.window.showInformationMessage(
        `CiteCheck Pro will create a timestamped backup and apply ${plans.reduce((n, p) => n + p.fixes.length, 0)} verified field ${plans.reduce((n, p) => n + p.fixes.length, 0) === 1 ? "update" : "updates"} across ${plans.length} ${plans.length === 1 ? "entry" : "entries"}.`,
        "Backup & Apply Fixes",
        "Cancel"
      );
      if (confirm !== "Backup & Apply Fixes") return;

      const outcome = await applySafeFixToFile(editor.document.uri.fsPath, plans);
      vscode.window.showInformationMessage(
        `CiteCheck Pro applied ${outcome.appliedCount} fix(es) (${outcome.newEntryCount}/${outcome.originalEntryCount} entries preserved). Backup saved to ${path.basename(outcome.backupPath || "")}.`
      );
    })
  );

  // Command 4: Export Verification Report (Pro)
  context.subscriptions.push(
    vscode.commands.registerCommand("citecheck.exportReport", async () => {
      const lic = await licenseManager.checkStatus(false);
      if (!lic.isPro) {
        await promptUpgradeToPro("Verification Report Export (Markdown & JSON)");
        return;
      }

      const reports = [...lastScanByUri.values()];
      if (reports.length === 0) {
        vscode.window.showWarningMessage("CiteCheck: Run a verification scan first before exporting a report.");
        return;
      }

      const format = await vscode.window.showQuickPick(["Markdown (.md)", "JSON (.json)"], {
        placeHolder: "Choose report export format",
      });
      if (!format) return;

      const isJson = format.includes("JSON");
      const fullReport = buildReport(reports, "pro");
      const content = isJson ? formatReportJson(fullReport) : formatReportMarkdown(fullReport);
      const defaultDir = path.dirname(reports[0].filePath);
      const defaultUri = vscode.Uri.file(
        path.join(defaultDir, isJson ? "citecheck-report.json" : "citecheck-report.md")
      );

      const saveUri = await vscode.window.showSaveDialog({
        defaultUri,
        filters: isJson ? { JSON: ["json"] } : { Markdown: ["md"] },
      });
      if (!saveUri) return;

      await fs.writeFile(saveUri.fsPath, content, "utf8");
      vscode.window.showInformationMessage(`CiteCheck Pro report exported to ${saveUri.fsPath}`);
    })
  );

  // Command: open the Getting Started walkthrough only when the user asks. Never opened on activation.
  context.subscriptions.push(
    vscode.commands.registerCommand("citecheck.openWalkthrough", async () => {
      if (showFirstInstallHint) {
        showFirstInstallHint = false;
        const lic = await licenseManager.checkStatus(false);
        await updateStatusBar(lic.isPro);
      }
      await vscode.commands.executeCommand(
        "workbench.action.openWalkthrough",
        "draftledger.citecheck-bibtex#citecheckGettingStarted",
        false
      );
    })
  );

  // Command: Unlock Pro ($15) — direct Creem checkout, only when the user asks
  context.subscriptions.push(
    vscode.commands.registerCommand("citecheck.openBooktabsStudio", () =>
      openSiblingTool("draftledger.booktabs-studio", "booktabsStudio.convertToBooktabs", "@id:draftledger.booktabs-studio")
    ),
    vscode.commands.registerCommand("citecheck.openLatexPreflight", () =>
      openSiblingTool("draftledger.latex-preflight", "latexPreflight.checkCurrentFile", "@id:draftledger.latex-preflight")
    ),
    vscode.commands.registerCommand("citecheck.unlockPro", async () => {
      await openProCheckout();
    })
  );

  // Status bar click for Free users: offer checkout or license entry, never on startup
  context.subscriptions.push(
    vscode.commands.registerCommand("citecheck.statusBarAction", async () => {
      const lic = await licenseManager.checkStatus(false);
      await updateStatusBar(lic.isPro);
      if (lic.isPro) {
        vscode.window.showInformationMessage(`CiteCheck License Status: ${lic.message}`);
        return;
      }
      const choice = await vscode.window.showQuickPick(
        [
          {
            label: "Unlock Pro ($15)",
            description: "One-time purchase on Creem",
            action: "checkout",
          },
          {
            label: "Enter License Key",
            description: "Activate a key from your Creem receipt",
            action: "activate",
          },
          {
            label: "Check License Status",
            description: lic.message,
            action: "status",
          },
        ],
        { placeHolder: "CiteCheck Free — unlock Pro or activate a license" }
      );
      if (!choice) return;
      if (choice.action === "checkout") {
        await openProCheckout();
      } else if (choice.action === "activate") {
        await vscode.commands.executeCommand("citecheck.activateLicense");
      } else if (choice.action === "status") {
        vscode.window.showInformationMessage(`CiteCheck License Status: ${lic.message}`);
      }
    })
  );

  // Command 5: Activate Pro License
  context.subscriptions.push(
    vscode.commands.registerCommand("citecheck.activateLicense", async () => {
      const key = await vscode.window.showInputBox({
        prompt: "Enter your CiteCheck for BibTeX Pro license key (from Creem receipt)",
        placeHolder: "XXXX-XXXX-XXXX-XXXX",
        ignoreFocusOut: true,
        password: false,
      });
      if (!key) return;

      const res = await licenseManager.activate(key);
      await updateStatusBar(res.isPro);
      if (res.isPro) {
        vscode.window.showInformationMessage(`CiteCheck: ${res.message}`);
      } else {
        vscode.window.showErrorMessage(`CiteCheck: ${res.message}`);
      }
    })
  );

  // Command 6: Check License Status
  context.subscriptions.push(
    vscode.commands.registerCommand("citecheck.checkLicenseStatus", async () => {
      const res = await licenseManager.checkStatus(true);
      await updateStatusBar(res.isPro);
      vscode.window.showInformationMessage(`CiteCheck License Status: ${res.message}`);
    })
  );

  // Command 7: Deactivate Pro License on This Device
  context.subscriptions.push(
    vscode.commands.registerCommand("citecheck.deactivateLicense", async () => {
      const confirm = await vscode.window.showWarningMessage(
        "Deactivate your CiteCheck Pro license on this device and free its activation slot?",
        "Deactivate",
        "Cancel"
      );
      if (confirm !== "Deactivate") return;

      const res = await licenseManager.deactivate();
      await updateStatusBar(false);
      if (res.ok) {
        vscode.window.showInformationMessage(`CiteCheck: ${res.message}`);
      } else {
        vscode.window.showWarningMessage(`CiteCheck: ${res.message}`);
      }
    })
  );
}

export function deactivate(): void {
  diagnosticCollection?.dispose();
  statusBarItem?.dispose();
  outputChannel?.dispose();
}
