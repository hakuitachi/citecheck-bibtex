# CiteCheck for BibTeX（中文文档）

[English README](./README.md)

**投稿前检查 BibTeX 参考文献。** 在 VS Code 与 Cursor 中直接发现虚构 DOI、元数据不匹配、已撤稿论文以及已正式发表的 arXiv 预印本——无需上传论文正文。

> **界面语言说明**：从 **0.1.11** 版本起，插件界面（命令面板、诊断提示、输出汇总、新手引导与 Pro 激活提示）已原生支持**简体中文与英文**，自动跟随编辑器显示语言（`zh-cn` / `zh-Hans` 显示简体中文，其余默认英文）。

[**解锁 Pro — $15 一次性买断**](https://www.creem.io/payment/prod_2HmM85AaBdc7B5iLs4me6K?utm_source=github) · [产品页](https://draftledger.store/products/citecheck-bibtex?utm_source=github) · [隐私说明](https://draftledger.store/privacy/citecheck-bibtex?utm_source=github)

![CiteCheck for BibTeX — DOI 核验、撤稿提醒与先备份再修复](https://raw.githubusercontent.com/hakuitachi/citecheck-bibtex/main/docs/images/00-hero-real-run.png)

## 免费版与 Pro 的区别

| 功能 | 免费版（Free） | Pro（$15 一次性买断，Creem） |
|---|---|---|
| 本地 `.bib` 规范检查（重复 citekey、重复 DOI、近似重复标题、缺失必填字段、非法 citekey、括号不匹配、占位符检查） | 不限条数 | 不限条数 |
| 在线 DOI / 文献元数据核验（Crossref） | 每个打开的 `.bib` 文件前 30 条 | 不限条数 |
| 核验结果标注说明 | 标注为 `metadata matched`（元数据已匹配），并明确提示**未检查撤稿状态** | 标注为 `verified`（已完成 Crossref + OpenAlex 联合核验与撤稿检查） |
| Crossref + OpenAlex 双源交叉核验 | — | 包含 |
| 工作区全部 `.bib` 文件批量扫描 | — | 包含 |
| 撤稿 / 撤回论文预警（Crossref + OpenAlex `is_retracted`） | — | 包含 |
| arXiv 预印本 → 正式发表版本升级检测 | — | 包含 |
| **先备份再一键安全修复**（生成带时间戳的 `.citecheck-backup-*` 并校验 0 条目丢失） | — | 包含 |
| 导出核验报告（Markdown 与 JSON） | — | 包含 |

> 免费版**不会**检查论文是否撤稿，因此对于元数据匹配的条目仅标注为 `metadata matched`，不会声称已完成撤稿核验；撤稿检测属于 Pro 功能。免费功能永久免费。

## 安装方式

### 方式一：通过 Open VSX 安装（Cursor、VSCodium、Windsurf 等编辑器）

CiteCheck for BibTeX 已上架 [Open VSX](https://open-vsx.org/extension/draftledger/citecheck-bibtex)：

1. 打开扩展面板（`Ctrl+Shift+X` / `Cmd+Shift+X`）。
2. 搜索 **CiteCheck for BibTeX** 或 `draftledger.citecheck-bibtex`，点击 **Install** 安装。

### 方式二：在 VS Code 中手动安装 `.vsix`

VS Code 默认使用 Microsoft Marketplace，CiteCheck for BibTeX 目前未上架该商店。可直接从 Open VSX 下载 `.vsix` 手动安装：

1. 打开 [Open VSX 页面](https://open-vsx.org/extension/draftledger/citecheck-bibtex)，下载最新版本的 `.vsix` 安装包。
2. 在 VS Code 中按 `Ctrl+Shift+P` / `Cmd+Shift+P` 打开命令面板，运行 `Extensions: Install from VSIX...`，选择刚下载的 `.vsix` 文件。
3. 或者在终端运行：
   ```bash
   code --install-extension <已下载的文件>.vsix
   ```

## 界面预览

| 实时诊断与 Problems 面板 | 撤稿与 arXiv 升级提醒 |
|---|---|
| ![诊断面板](https://raw.githubusercontent.com/hakuitachi/citecheck-bibtex/main/docs/images/02-diagnostics.png) | ![撤稿与 arXiv 升级提醒](https://raw.githubusercontent.com/hakuitachi/citecheck-bibtex/main/docs/images/03-retraction-arxiv.png) |

| 先备份再安全修复与导出报告 |
|---|
| ![安全修复与导出报告](https://raw.githubusercontent.com/hakuitachi/citecheck-bibtex/main/docs/images/04-safe-fix-report.png) |

## 实际运行示例（`test/fixtures/sample-mixed.bib`）

以下结果来自对本仓库自带测试集 [`test/fixtures/sample-mixed.bib`](./test/fixtures/sample-mixed.bib)（共 8 条 BibTeX 记录）执行 CiteCheck 0.1.10 在线核验的实际输出。

### 1. 免费版（Free）实际输出

通知栏摘要：

```text
CiteCheck finished: 4/8 metadata matched, 4 flagged, 8 local hygiene issues. Retractions were not checked on the Free tier (retraction checks are a Pro feature). See Problems panel.
```

输出面板（Output）：

```text
CiteCheck: sample-mixed.bib
Entries: 8
Checked online: 8 (Free tier, first 30 per file)
Metadata matched: 4
Flagged: 4
Local hygiene issues: 8
Details are in the Problems panel.
Retractions were not checked on the Free tier (retraction checks are a Pro feature).
Pro: unlimited entries, batch DOI/Crossref/retraction checks, and report export. Unlock Pro ($15).
```

- **4 条元数据匹配（`metadata matched`，免费版未检查撤稿）**：`lecun2015deep`、`he2016deep`、`mehra2020retracted`、`devlin2018bert_arxiv`。
- **4 条被标红/预警（`flagged`）**：
  - `hallucinated2025quantum`：DOI `10.1109/jfakes.2025.9999999` 在 Crossref 中不存在（疑似虚构或失效 DOI）。
  - `mismatch2023wrongdoi`：DOI `10.1038/nature14539` 实际指向另一篇论文 *"Deep learning" (2015)*（标题匹配度 0%）。
  - 重复条目 `lecun2015deep` 与 `bad key spaces`：在 Crossref 中未匹配到对应文献。
- **8 项本地规范问题（`local hygiene issues`）**：重复 DOI（`10.1038/nature14539`）、重复 citekey（`lecun2015deep`）、占位符标题与期刊名（`TODO venue`）、异常年份（`2099`）、含空格的非法 citekey（`bad key spaces`）、缺失必填字段 `author` 与 `year`。

### 2. Pro 实际输出对比

通知栏摘要：

```text
CiteCheck finished: 2/8 verified, 6 flagged, 8 local hygiene issues. See Problems panel.
```

与免费版相比，Pro 额外识别出 2 条高风险条目：

- `mehra2020retracted` → **`retracted`（已撤稿）**：`RETRACTED PAPER: Crossref update-to: Retraction (DOI: 10.1016/s0140-6736(20)31174-0). Verify before citing.`
- `devlin2018bert_arxiv` → **`arxiv_published_available`（已有正式发表版本）**：检测到 `arXiv:1810.04805` 已正式发表于 NAACL-HLT 2019（`DOI: 10.18653/v1/n19-1423`）。
- `lecun2015deep` 与 `he2016deep` 通过 Crossref + OpenAlex 双源核验，标注为 `verified`。

## 购买与激活 Pro（$15 一次性买断）

Pro 采用 **BYOL（自带许可证密钥）** 模式，价格为 **$15 一次性买断**，通过 Creem 结账：

1. 在编辑器命令面板运行 `CiteCheck: Unlock Pro ($15)`，或直接打开购买链接：  
   [https://www.creem.io/payment/prod_2HmM85AaBdc7B5iLs4me6K?utm_source=github](https://www.creem.io/payment/prod_2HmM85AaBdc7B5iLs4me6K?utm_source=github)
2. 完成付款后，从 Creem 收据页面或确认邮件中复制你的 License Key。
3. 回到 VS Code / Cursor，打开命令面板（`Ctrl+Shift+P` / `Cmd+Shift+P`），运行：
   - `CiteCheck: Activate Pro License`
4. 粘贴 License Key 并回车确认。密钥会保存在编辑器加密的 `SecretStorage` 中。
5. 如需随时确认状态或更换设备，可运行：
   - `CiteCheck: Check License Status`（查看当前许可证状态）
   - `CiteCheck: Deactivate Pro License on This Device`（在当前设备解绑）

## 常用命令（跟随编辑器语言显示中文或英文）

打开命令面板（`Ctrl+Shift+P` / `Cmd+Shift+P`）：

- `CiteCheck: Open Getting Started Walkthrough` — 打开新手引导
- `CiteCheck: Verify Current .bib File` — 检查当前 `.bib` 文件
- `CiteCheck: Verify All Workspace .bib Files (Pro)` — 扫描整个工作区的 `.bib` 文件（Pro）
- `CiteCheck: Safe Fix .bib (Backup First, Pro)` — 先备份再一键安全修复（Pro）
- `CiteCheck: Export Verification Report (Pro)` — 导出 Markdown / JSON 核验报告（Pro）
- `CiteCheck: Unlock Pro ($15)` — 打开 Pro 购买页
- `CiteCheck: Activate Pro License` — 激活 Pro 许可证
- `CiteCheck: Check License Status` — 检查许可证状态
- `CiteCheck: Deactivate Pro License on This Device` — 在当前设备停用许可证

## 隐私与数据处理

- **绝不上传论文正文。**
- 在线核验仅将单条文献的 DOI、标题和第一作者姓名发送到公开学术接口（**Crossref** 与 **OpenAlex**）。
- Pro 许可证激活与校验仅向 **Creem**（`/v1/client/licenses/*`）发送你的许可证密钥与非身份标识设备名（例如 `VS Code (hostname)`），密钥保存在 VS Code 加密的 `SecretStorage` 中。
- 不含任何统计埋点、遥测或追踪像素。
- 完整隐私政策：[https://draftledger.store/privacy/citecheck-bibtex?utm_source=github](https://draftledger.store/privacy/citecheck-bibtex?utm_source=github)

## 核验准确性提示

自动文献匹配依赖 Crossref 与 OpenAlex 中的出版商元数据，个别期刊或会议可能存在元数据延迟或缺失。在提交论文前，请通过诊断中附带的证据链接人工复核被标记的条目。

---

**相关科研工具**
- 产品页：[Draft & Ledger — CiteCheck for BibTeX](https://draftledger.store/products/citecheck-bibtex?utm_source=github)
- 配套插件：[Booktabs Studio](https://open-vsx.org/extension/draftledger/booktabs-studio?utm_source=github)（CSV/Markdown/JSON 实验日志一键生成规范 booktabs 表格）
- 配套插件：[LaTeX Preflight](https://open-vsx.org/extension/draftledger/latex-preflight?utm_source=github)（投稿前检查断链交叉引用、缺失图片、双盲匿名与残留 TODO）
- 教程示例：[CiteCheck 撤稿检查教程（英文）](https://gist.github.com/hakuitachi/b0bf54083db74b1cf77f1b96fb97d0e3)
- 免费网页微工具：[CiteFlow Web Hub](https://citeflow-web-hub.vercel.app)
- 出品团队：[AutoResearch](https://autoresearch.me) · [Draft & Ledger](https://draftledger.store/?utm_source=github)
