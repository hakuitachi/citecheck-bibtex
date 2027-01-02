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
import { resolveLocale, setRuntimeLocale, t } from "./i18n";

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
    statusBarItem.text = t("$(mortar-board) CiteCheck: Quick Start", "$(mortar-board) CiteCheck：快速开始");
    statusBarItem.tooltip = t(
      "New to CiteCheck for BibTeX? Click to open the 4-step Getting Started guide.",
      "初次使用 CiteCheck for BibTeX？点击打开 4 步入门指南。"
    );
    statusBarItem.command = "citecheck.openWalkthrough";
    statusBarItem.show();
    return;
  }
  if (isPro || summaryText) {
    showFirstInstallHint = false;
  }
  const badge = isPro
    ? "$(verified-filled) CiteCheck Pro"
    : t("$(book) CiteCheck Free · Unlock Pro ($15)", "$(book) CiteCheck 免费版 · 解锁 Pro（$15）");
  statusBarItem.text = summaryText ? `${badge}: ${summaryText}` : badge;
  statusBarItem.tooltip = isPro
    ? t(
        "CiteCheck for BibTeX Pro active — click to check license status",
        "CiteCheck for BibTeX Pro 已激活，点击查看许可证状态"
      )
    : t(
        "CiteCheck for BibTeX Free (first 30 online checks/file). Retractions are not checked on the Free tier — click for Unlock Pro ($15)",
        "CiteCheck for BibTeX 免费版（每文件前 30 条在线检查）。免费版未检查撤稿状态（撤稿检查为 Pro 功能），点击解锁 Pro（$15）"
      );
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
  const unlockLabel = t("Unlock Pro ($15)", "解锁 Pro（$15）");
  const enterKeyLabel = t("Enter License Key", "输入许可证密钥");
  const choice = await vscode.window.showInformationMessage(
    t(
      `${featureName} is a CiteCheck Pro feature ($15 one-time via Creem, unlocks unlimited workspace scans, OpenAlex multi-source corroboration, retraction alerts, arXiv published upgrades, backup-first safe fix, and Markdown/JSON report export).`,
      `${featureName} 是 CiteCheck Pro 功能（$15 一次性买断，经 Creem 支付；可解锁无限工作区扫描、OpenAlex 多源交叉验证、撤稿提醒、arXiv 正式发表版本升级建议、备份优先的安全修复以及 Markdown/JSON 报告导出）。`
    ),
    unlockLabel,
    enterKeyLabel
  );
  if (choice === unlockLabel) {
    await openProCheckout();
  } else if (choice === enterKeyLabel) {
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
      progress?.report({
        message: t(`Checking ${completed}/${total}: ${citekey}`, `正在检查 ${completed}/${total}：${citekey}`),
      });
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
    vscode.window.showWarningMessage(
      t(
        "CiteCheck: No .bib file found in workspace. Open a .bib file first to verify references.",
        "CiteCheck：工作区中未找到 .bib 文件。请先打开 .bib 文件再验证参考文献。"
      )
    );
    return undefined;
  }
  let targetUri = files[0];
  if (files.length > 1) {
    const picked = await vscode.window.showQuickPick(
      files.map((u) => ({ label: vscode.workspace.asRelativePath(u), uri: u })),
      {
        placeHolder: t(
          "Select a .bib file to verify with CiteCheck",
          "选择要使用 CiteCheck 验证的 .bib 文件"
        ),
      }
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
  // UI follows the editor language; English remains the default everywhere else.
  setRuntimeLocale(resolveLocale(vscode.env.language));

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
          title: t(
            `CiteCheck: Verifying ${path.basename(editor.document.fileName)}...`,
            `CiteCheck：正在验证 ${path.basename(editor.document.fileName)}...`
          ),
          cancellable: false,
        },
        async (progress) => {
          const report = await scanSingleDocument(editor.document, lic.isPro, progress);
          const verified = report.verificationResults.filter((r) => r.status === "verified").length;
          const issues = report.verificationResults.filter(
            (r) => r.status !== "verified" && r.status !== "skipped_free_limit"
          ).length;

          await updateStatusBar(
            lic.isPro,
            t(
              `${verified} ${lic.isPro ? "ok" : "metadata matched"}, ${issues} flagged`,
              `${verified} ${lic.isPro ? "已通过" : "条元数据已匹配"}，${issues} 处被标记`
            )
          );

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
            const unlockLabel = t("Unlock Pro ($15)", "解锁 Pro（$15）");
            const enterKeyLabel = t("Enter License Key", "输入许可证密钥");
            const action = await vscode.window.showInformationMessage(
              freeLimitPrompt(counts),
              unlockLabel,
              enterKeyLabel
            );
            if (action === unlockLabel) {
              await openProCheckout();
            } else if (action === enterKeyLabel) {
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
        await promptUpgradeToPro(t("Workspace-wide .bib scanning", "全工作区 .bib 扫描"));
        return;
      }

      const bibFiles = await vscode.workspace.findFiles("**/*.bib", "**/node_modules/**");
      if (bibFiles.length === 0) {
        vscode.window.showInformationMessage(
          t("CiteCheck: No .bib files found in workspace.", "CiteCheck：工作区中未找到 .bib 文件。")
        );
        return;
      }

      await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: t(
            `CiteCheck Pro: Scanning ${bibFiles.length} .bib ${bibFiles.length === 1 ? "file" : "files"}...`,
            `CiteCheck Pro：正在扫描 ${bibFiles.length} 个 .bib 文件...`
          ),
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
          await updateStatusBar(
            true,
            t(`${bibFiles.length} files, ${totalFlagged} flagged`, `${bibFiles.length} 个文件，${totalFlagged} 处被标记`)
          );
          const scanLine = t(
            `CiteCheck Pro scanned ${bibFiles.length} ${bibFiles.length === 1 ? "file" : "files"} (${totalEntries} entries, ${totalFlagged} flagged). See Problems panel.`,
            `CiteCheck Pro 已扫描 ${bibFiles.length} 个文件（共 ${totalEntries} 个条目，${totalFlagged} 处被标记）。请查看“问题”面板。`
          );
          outputChannel.appendLine(scanLine);
          outputChannel.appendLine(
            t(
              "CiteCheck Pro: unlimited entries, workspace scan, retraction checks, safe fix, and report export are active.",
              "CiteCheck Pro：无限条目、工作区扫描、撤稿检查、安全修复与报告导出已启用。"
            )
          );
          outputChannel.appendLine("");
          outputChannel.show(true);
          vscode.window.showInformationMessage(scanLine);
        }
      );
    })
  );

  // Command 3: Safe Fix .bib (Backup First, Pro)
  context.subscriptions.push(
    vscode.commands.registerCommand("citecheck.safeFixCurrentFile", async () => {
      const lic = await licenseManager.checkStatus(false);
      if (!lic.isPro) {
        await promptUpgradeToPro(t("Backup-first Safe One-Click Fix", "备份优先的安全一键修复"));
        return;
      }

      const editor = vscode.window.activeTextEditor;
      if (!editor || !editor.document.fileName.toLowerCase().endsWith(".bib")) {
        vscode.window.showWarningMessage(t("CiteCheck: Open a .bib file first.", "CiteCheck：请先打开 .bib 文件。"));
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
        vscode.window.showInformationMessage(
          t(
            "CiteCheck Pro: No automatic field fixes available for this file.",
            "CiteCheck Pro：此文件没有可自动修复的字段。"
          )
        );
        return;
      }

      const fixCount = plans.reduce((n, p) => n + p.fixes.length, 0);
      const confirm = await vscode.window.showInformationMessage(
        t(
          `CiteCheck Pro will create a timestamped backup and apply ${fixCount} verified field ${fixCount === 1 ? "update" : "updates"} across ${plans.length} ${plans.length === 1 ? "entry" : "entries"}.`,
          `CiteCheck Pro 将创建带时间戳的备份，并对 ${plans.length} 个条目应用 ${fixCount} 处已验证的字段更新。`
        ),
        t("Backup & Apply Fixes", "备份并应用修复"),
        t("Cancel", "取消")
      );
      if (confirm !== t("Backup & Apply Fixes", "备份并应用修复")) return;

      const outcome = await applySafeFixToFile(editor.document.uri.fsPath, plans);
      vscode.window.showInformationMessage(
        t(
          `CiteCheck Pro applied ${outcome.appliedCount} fix(es) (${outcome.newEntryCount}/${outcome.originalEntryCount} entries preserved). Backup saved to ${path.basename(outcome.backupPath || "")}.`,
          `CiteCheck Pro 已应用 ${outcome.appliedCount} 处修复（保留 ${outcome.newEntryCount}/${outcome.originalEntryCount} 个条目）。备份已保存到 ${path.basename(outcome.backupPath || "")}。`
        )
      );
    })
  );

  // Command 4: Export Verification Report (Pro)
  context.subscriptions.push(
    vscode.commands.registerCommand("citecheck.exportReport", async () => {
      const lic = await licenseManager.checkStatus(false);
      if (!lic.isPro) {
        await promptUpgradeToPro(
          t("Verification Report Export (Markdown & JSON)", "验证报告导出（Markdown 与 JSON）")
        );
        return;
      }

      const reports = [...lastScanByUri.values()];
      if (reports.length === 0) {
        vscode.window.showWarningMessage(
          t(
            "CiteCheck: Run a verification scan first before exporting a report.",
            "CiteCheck：请先运行验证扫描，然后再导出报告。"
          )
        );
        return;
      }

      const format = await vscode.window.showQuickPick(["Markdown (.md)", "JSON (.json)"], {
        placeHolder: t("Choose report export format", "选择报告导出格式"),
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
      vscode.window.showInformationMessage(
        t(`CiteCheck Pro report exported to ${saveUri.fsPath}`, `CiteCheck Pro 报告已导出到 ${saveUri.fsPath}`)
      );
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
        vscode.window.showInformationMessage(
          t(`CiteCheck License Status: ${lic.message}`, `CiteCheck 许可证状态：${lic.message}`)
        );
        return;
      }
      const choice = await vscode.window.showQuickPick(
        [
          {
            label: t("Unlock Pro ($15)", "解锁 Pro（$15）"),
            description: t("One-time purchase on Creem", "在 Creem 上一次性购买"),
            action: "checkout",
          },
          {
            label: t("Enter License Key", "输入许可证密钥"),
            description: t("Activate a key from your Creem receipt", "激活 Creem 收据中的密钥"),
            action: "activate",
          },
          {
            label: t("Check License Status", "检查许可证状态"),
            description: lic.message,
            action: "status",
          },
        ],
        {
          placeHolder: t(
            "CiteCheck Free — unlock Pro or activate a license",
            "CiteCheck 免费版，解锁 Pro 或激活许可证"
          ),
        }
      );
      if (!choice) return;
      if (choice.action === "checkout") {
        await openProCheckout();
      } else if (choice.action === "activate") {
        await vscode.commands.executeCommand("citecheck.activateLicense");
      } else if (choice.action === "status") {
        vscode.window.showInformationMessage(
          t(`CiteCheck License Status: ${lic.message}`, `CiteCheck 许可证状态：${lic.message}`)
        );
      }
    })
  );

  // Command 5: Activate Pro License
  context.subscriptions.push(
    vscode.commands.registerCommand("citecheck.activateLicense", async () => {
      const key = await vscode.window.showInputBox({
        prompt: t(
          "Enter your CiteCheck for BibTeX Pro license key (from Creem receipt)",
          "输入你的 CiteCheck for BibTeX Pro 许可证密钥（来自 Creem 收据）"
        ),
        placeHolder: "XXXX-XXXX-XXXX-XXXX",
        ignoreFocusOut: true,
        password: false,
      });
      if (!key) return;

      const res = await licenseManager.activate(key);
      await updateStatusBar(res.isPro);
      if (res.isPro) {
        vscode.window.showInformationMessage(t(`CiteCheck: ${res.message}`, `CiteCheck：${res.message}`));
      } else {
        vscode.window.showErrorMessage(t(`CiteCheck: ${res.message}`, `CiteCheck：${res.message}`));
      }
    })
  );

  // Command 6: Check License Status
  context.subscriptions.push(
    vscode.commands.registerCommand("citecheck.checkLicenseStatus", async () => {
      const res = await licenseManager.checkStatus(true);
      await updateStatusBar(res.isPro);
      vscode.window.showInformationMessage(
        t(`CiteCheck License Status: ${res.message}`, `CiteCheck 许可证状态：${res.message}`)
      );
    })
  );

  // Command 7: Deactivate Pro License on This Device
  context.subscriptions.push(
    vscode.commands.registerCommand("citecheck.deactivateLicense", async () => {
      const deactivateLabel = t("Deactivate", "停用");
      const confirm = await vscode.window.showWarningMessage(
        t(
          "Deactivate your CiteCheck Pro license on this device and free its activation slot?",
          "要在此设备上停用 CiteCheck Pro 许可证并释放其激活名额吗？"
        ),
        deactivateLabel,
        t("Cancel", "取消")
      );
      if (confirm !== deactivateLabel) return;

      const res = await licenseManager.deactivate();
      await updateStatusBar(false);
      if (res.ok) {
        vscode.window.showInformationMessage(t(`CiteCheck: ${res.message}`, `CiteCheck：${res.message}`));
      } else {
        vscode.window.showWarningMessage(t(`CiteCheck: ${res.message}`, `CiteCheck：${res.message}`));
      }
    })
  );
}

export function deactivate(): void {
  diagnosticCollection?.dispose();
  statusBarItem?.dispose();
  outputChannel?.dispose();
}
