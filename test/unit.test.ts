import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as os from "node:os";
import * as http from "node:http";

import { parseBibTeX } from "../src/bibtex/parser";
import { runLocalHygiene, extractCitedKeysFromTex, checkTexCiteCrossRef } from "../src/bibtex/hygiene";
import { verifyEntries, FREE_ONLINE_LIMIT } from "../src/verify/verifier";
import { applySafeFixToFile, computeSafeBibFix } from "../src/fixer/safeFixer";
import { buildReport, formatReportMarkdown, formatReportJson } from "../src/report/exporter";
import { LicenseManager, REVALIDATE_INTERVAL_MS, OFFLINE_GRACE_MS } from "../src/license/licenseManager";
import { freeLimitPrompt, formatCheckOutput, proFooterLine } from "../src/report/checkSummary";

const FIXTURES_DIR = path.resolve(__dirname, "fixtures");

test("Parser preserves exact entry count, raw text, and detects unbalanced braces", async () => {
  const sample = await fs.readFile(path.join(FIXTURES_DIR, "sample-mixed.bib"), "utf8");
  const parsed = parseBibTeX(sample);
  assert.equal(parsed.entries.length, 8);
  assert.equal(parsed.syntaxIssues.length, 0);
  assert.equal(parsed.entries[0].citekey, "lecun2015deep");
  assert.equal(parsed.entries[0].fields.doi.value, "10.1038/nature14539");
  assert.equal(sample.slice(parsed.entries[0].startOffset, parsed.entries[0].endOffset), parsed.entries[0].rawText);

  const broken = `@article{broken2024,
  author = {Test, A.},
  title = {Missing closing brace
`;
  const brokenParsed = parseBibTeX(broken);
  assert.equal(brokenParsed.syntaxIssues.length, 1);
  assert.equal(brokenParsed.entries[0].malformed, true);
});

test("Local hygiene detects duplicate citekey, duplicate DOI, missing fields, bad citekey, placeholder, and invalid year", async () => {
  const sample = await fs.readFile(path.join(FIXTURES_DIR, "sample-mixed.bib"), "utf8");
  const parsed = parseBibTeX(sample);
  const issues = runLocalHygiene(parsed);
  const codes = new Set(issues.map((i) => i.code));

  assert.ok(codes.has("duplicate_citekey"), "Expected duplicate_citekey");
  assert.ok(codes.has("duplicate_doi"), "Expected duplicate_doi");
  assert.ok(codes.has("missing_required_field"), "Expected missing_required_field");
  assert.ok(codes.has("invalid_citekey"), "Expected invalid_citekey");
  assert.ok(codes.has("placeholder_value"), "Expected placeholder_value");
  assert.ok(codes.has("invalid_year"), "Expected invalid_year");

  // .tex citation cross-reference helper
  const tex = String.raw`% \cite{commentedOut}
We build on \cite{lecun2015deep,he2016deep} and \citep[see][]{missingInBib}.`;
  const cited = extractCitedKeysFromTex(tex);
  const xref = checkTexCiteCrossRef(parsed.entries, cited);
  assert.deepEqual(xref.missingFromBib, ["missingInBib"]);
  assert.ok(xref.unusedInBib.some((e) => e.citekey === "hallucinated2025quantum"));
});

test("Free tier enforces 30-entry online cap; Pro tier scans all 35 entries", async () => {
  const raw = await fs.readFile(path.join(FIXTURES_DIR, "large-35-entries.bib"), "utf8");
  const parsed = parseBibTeX(raw);
  assert.equal(parsed.entries.length, 35);

  const mockFetch: typeof fetch = async (input) => {
    const url = String(input);
    const m = url.match(/10\.1000%2Ftest\.(\d+)/i);
    const num = m ? m[1] : "1";
    if (url.includes("api.crossref.org")) {
      return new Response(
        JSON.stringify({
          message: {
            DOI: `10.1000/test.${num}`,
            title: [`Synthetic Benchmark Paper Number ${num} on Industrial Diagnostics`],
            author: [{ given: "First", family: `Author${num}` }],
            issued: { "date-parts": [[2024]] },
            type: "journal-article",
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    return new Response(
      JSON.stringify({
        id: `https://openalex.org/W${num}`,
        doi: `https://doi.org/10.1000/test.${num}`,
        title: `Synthetic Benchmark Paper Number ${num} on Industrial Diagnostics`,
        publication_year: 2024,
        is_retracted: false,
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  };

  const freeRes = await verifyEntries(parsed.entries, { isPro: false, fetchFn: mockFetch, delayMs: 0 });
  assert.equal(freeRes.checkedOnlineCount, FREE_ONLINE_LIMIT);
  assert.equal(freeRes.skippedFreeCount, 5);
  assert.equal(freeRes.results.filter((r) => r.status === "skipped_free_limit").length, 5);

  const proRes = await verifyEntries(parsed.entries, { isPro: true, fetchFn: mockFetch, delayMs: 0 });
  assert.equal(proRes.checkedOnlineCount, 35);
  assert.equal(proRes.skippedFreeCount, 0);
  assert.equal(proRes.results.filter((r) => r.status === "verified").length, 35);
});

test("Backup-first Safe Fixer creates timestamped backup and preserves 100% of entries", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "citecheck-fix-"));
  const target = path.join(tmpDir, "refs.bib");
  const original = await fs.readFile(path.join(FIXTURES_DIR, "sample-mixed.bib"), "utf8");
  await fs.writeFile(target, original, "utf8");

  const outcome = await applySafeFixToFile(
    target,
    [
      {
        citekey: "devlin2018bert_arxiv",
        fixes: [
          { field: "doi", newValue: "10.18653/v1/N19-1423", reason: "Upgrade arXiv to published DOI" },
          { field: "year", newValue: "2019", reason: "Update year to published year" },
        ],
      },
    ],
    new Date("2026-12-25T16:45:00Z")
  );

  assert.equal(outcome.appliedCount, 2);
  assert.equal(outcome.originalEntryCount, 8);
  assert.equal(outcome.newEntryCount, 8);
  assert.ok(outcome.backupPath && outcome.backupPath.includes("refs.bib.citecheck-backup-"));

  const backupText = await fs.readFile(outcome.backupPath!, "utf8");
  assert.equal(backupText, original, "Backup file must be byte-for-byte identical to original");

  const updatedText = await fs.readFile(target, "utf8");
  const updatedParsed = parseBibTeX(updatedText);
  assert.equal(updatedParsed.entries.length, 8);
  const bert = updatedParsed.entries.find((e) => e.citekey === "devlin2018bert_arxiv");
  assert.equal(bert?.fields.doi?.value, "10.18653/v1/N19-1423");
  assert.equal(bert?.fields.year?.value, "2019");
  // Untouched entry must remain identical
  const lecunOrig = parseBibTeX(original).entries[0].rawText;
  assert.equal(updatedParsed.entries[0].rawText, lecunOrig);

  await fs.rm(tmpDir, { recursive: true, force: true });
});

test("Report exporter generates structured Markdown and JSON", () => {
  const report = buildReport(
    [
      {
        filePath: "/tmp/sample.bib",
        totalEntries: 3,
        checkedOnlineCount: 3,
        skippedFreeCount: 0,
        hygieneIssues: [
          { code: "missing_required_field", severity: "warning", message: "Missing year", line: 10, citekey: "k3" },
        ],
        verificationResults: [
          { citekey: "k1", line: 1, status: "verified", message: "OK", evidenceUrls: ["https://doi.org/10.1038/nature14539"] },
          { citekey: "k2", line: 5, status: "retracted", message: "RETRACTED", evidenceUrls: ["https://doi.org/10.1016/S0140-6736(20)31180-6"] },
        ],
      },
    ],
    "pro"
  );
  const md = formatReportMarkdown(report);
  assert.ok(md.includes("# CiteCheck for BibTeX — Verification Report"));
  assert.ok(md.includes("| Retracted | 1 |"));
  assert.ok(md.includes("k2"));

  const parsedJson = JSON.parse(formatReportJson(report));
  assert.equal(parsedJson.summary.retracted, 1);
  assert.equal(parsedJson.summary.localHygieneIssues, 1);
});

test("Creem License Manager contract test via local HTTP server (activate, 24h cache, validate, 404, wrong product_id, 500 7-day grace, deactivate)", async () => {
  let mode: "ok" | "wrong_product" | "not_found" | "server_error" = "ok";
  let validateHits = 0;
  let deactivateHits = 0;

  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      // Security assertion: extension MUST NEVER send x-api-key
      assert.equal(req.headers["x-api-key"], undefined, "Client must NEVER send x-api-key");
      const json = JSON.parse(body || "{}");

      if (req.url === "/v1/client/licenses/activate") {
        if (json.key === "BAD-KEY") {
          res.writeHead(404, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ message: "Not found" }));
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            status: "active",
            key: json.key,
            product_id: mode === "wrong_product" ? "prod_other_app" : "prod_citecheck_live",
            activation: 1,
            activation_limit: 3,
            instance: { id: "inst_123", name: json.instance_name, status: "active" },
          })
        );
        return;
      }

      if (req.url === "/v1/client/licenses/validate") {
        validateHits++;
        if (mode === "not_found") {
          res.writeHead(404, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ message: "License not found" }));
          return;
        }
        if (mode === "server_error") {
          res.writeHead(500, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ message: "Upstream error" }));
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            status: "active",
            key: json.key,
            product_id: mode === "wrong_product" ? "prod_other_app" : "prod_citecheck_live",
            activation: 1,
            activation_limit: 3,
            instance: { id: json.instance_id, status: "active" },
          })
        );
        return;
      }

      if (req.url === "/v1/client/licenses/deactivate") {
        deactivateHits++;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ status: "inactive", instance: { id: json.instance_id, status: "deactivated" } }));
        return;
      }

      res.writeHead(404);
      res.end();
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const secretMap = new Map<string, string>();
    const stateMap = new Map<string, unknown>();
    let now = 1_700_000_000_000;

    const mgr = new LicenseManager({
      secrets: {
        get: async (k) => secretMap.get(k),
        store: async (k, v) => { secretMap.set(k, v); },
        delete: async (k) => { secretMap.delete(k); },
      },
      state: {
        get: <T>(k: string) => stateMap.get(k) as T | undefined,
        update: async (k, v) => { stateMap.set(k, v); },
      },
      getConfig: () => ({
        expectedProductId: "prod_citecheck_live",
        apiBaseUrl: baseUrl,
        allowLocalTestLicense: false,
      }),
      nowFn: () => now,
    });

    // 1. Local test key rejected when dev flag is false
    const localRejected = await mgr.activate("CITECHECK-LOCAL-TEST-PRO");
    assert.notEqual(localRejected.source, "local_test", "Local test mode must not activate when allowLocalTestLicense is false");
    // Actually localRejected sends to mock server which returns active if key != BAD-KEY; let's test BAD-KEY 404 first:
    const badAct = await mgr.activate("BAD-KEY");
    assert.equal(badAct.isPro, false);

    // 2. Wrong product_id rejected on activation
    mode = "wrong_product";
    const wrongProd = await mgr.activate("KEY-OTHER-PRODUCT");
    assert.equal(wrongProd.isPro, false);
    assert.ok(wrongProd.message.includes("different product"));

    // 3. Valid activation
    mode = "ok";
    const act = await mgr.activate("KEY-VALID-123");
    assert.equal(act.isPro, true);
    assert.equal(secretMap.get("citecheck.pro.licenseKey"), "KEY-VALID-123");
    assert.equal(secretMap.get("citecheck.pro.instanceId"), "inst_123");

    // 4. Within 24h -> cache_fresh, 0 validate hits
    now += REVALIDATE_INTERVAL_MS / 2;
    const cached = await mgr.checkStatus(false);
    assert.equal(cached.isPro, true);
    assert.equal(cached.source, "cache_fresh");
    assert.equal(validateHits, 0);

    // 5. After 24h with 500 error -> offline_grace (within 7 days)
    now += REVALIDATE_INTERVAL_MS;
    mode = "server_error";
    const grace = await mgr.checkStatus(false);
    assert.equal(grace.isPro, true);
    assert.equal(grace.source, "offline_grace");
    assert.equal(validateHits, 1);

    // 6. After 8 days with 500 error -> offline grace expired -> Pro disabled
    now += OFFLINE_GRACE_MS + 1000;
    const expiredGrace = await mgr.checkStatus(false);
    assert.equal(expiredGrace.isPro, false);
    assert.equal(validateHits, 2);

    // 7. Server recovers -> live validation restores Pro
    mode = "ok";
    const recovered = await mgr.checkStatus(true);
    assert.equal(recovered.isPro, true);
    assert.equal(recovered.source, "live");

    // 8. 404 invalid revokes Pro immediately
    mode = "not_found";
    const revoked = await mgr.checkStatus(true);
    assert.equal(revoked.isPro, false);
    assert.equal(revoked.source, "revoked");

    // 9. Deactivate calls endpoint & clears secrets
    mode = "ok";
    await mgr.activate("KEY-VALID-123");
    const deact = await mgr.deactivate();
    assert.equal(deact.ok, true);
    assert.equal(deactivateHits, 1);
    assert.equal(secretMap.size, 0);
  } finally {
    server.close();
  }
});

test("production defaults: publisher draftledger, live Creem product/checkout, local test license disabled", async () => {
  const pkg = JSON.parse(await fs.readFile(path.resolve(__dirname, "..", "package.json"), "utf8"));
  assert.equal(pkg.publisher, "draftledger");
  const props = pkg.contributes.configuration.properties;
  assert.equal(props["citecheck.creem.productId"].default, "prod_2HmM85AaBdc7B5iLs4me6K");
  assert.equal(props["citecheck.creem.checkoutUrl"].default, "https://www.creem.io/payment/prod_2HmM85AaBdc7B5iLs4me6K");
  assert.equal(props["citecheck.creem.apiBaseUrl"].default, "https://api.creem.io");
  assert.equal(props["citecheck.dev.allowLocalTestLicense"].default, false);

  const extSrc = await fs.readFile(path.resolve(__dirname, "..", "src", "extension.ts"), "utf8");
  assert.ok(extSrc.includes('"prod_2HmM85AaBdc7B5iLs4me6K"'));
  assert.ok(extSrc.includes("https://www.creem.io/payment/prod_2HmM85AaBdc7B5iLs4me6K"));
  assert.equal(extSrc.includes("prod_citecheck_bibtex_pro_tbd"), false);
  assert.equal(extSrc.includes("https://draftledger.store/citecheck-pro"), false);
});

test("Free-tier prompt and check output quantify unchecked entries and end with one Pro line", async () => {
  const limited = {
    fileName: "refs.bib",
    totalEntries: 35,
    checkedOnlineCount: 30,
    skippedFreeCount: 5,
    verified: 28,
    flagged: 2,
    hygieneIssues: 1,
    isPro: false,
  };
  const prompt = freeLimitPrompt(limited);
  assert.ok(prompt.includes("5 more entries unchecked on Free tier"));
  assert.ok(prompt.includes("Unlock Pro ($15)"));

  const out = formatCheckOutput(limited);
  const lines = out.trimEnd().split("\n");
  assert.equal(lines[lines.length - 1], proFooterLine(limited));
  assert.ok(lines[lines.length - 1].includes("5 more entries unchecked on Free tier"));
  assert.ok(lines[lines.length - 1].includes("Unlock Pro ($15)"));
  assert.equal(lines.filter((l) => l.includes("Unlock Pro ($15)")).length, 1);

  const withinFree = { ...limited, totalEntries: 8, checkedOnlineCount: 8, skippedFreeCount: 0 };
  const footer = proFooterLine(withinFree);
  assert.ok(footer.includes("Unlock Pro ($15)"));
  assert.equal(footer.includes("unchecked"), false);

  const pro = { ...limited, skippedFreeCount: 0, checkedOnlineCount: 35, isPro: true };
  assert.equal(proFooterLine(pro).includes("Unlock Pro"), false);

  const singular = freeLimitPrompt({ ...limited, skippedFreeCount: 1, totalEntries: 31 });
  assert.ok(singular.includes("1 more entry unchecked on Free tier"));
});

test("walkthrough manifest: 4 steps, packaged markdown media, real command links, no startup popup", async () => {
  const root = path.resolve(__dirname, "..");
  const pkg = JSON.parse(await fs.readFile(path.join(root, "package.json"), "utf8"));
  assert.equal(pkg.version, "0.1.10");
  const walks = pkg.contributes.walkthroughs;
  assert.equal(walks.length, 1);
  const walk = walks[0];
  assert.equal(walk.id, "citecheckGettingStarted");
  assert.ok(walk.title && walk.description);
  assert.ok(walk.steps.length >= 3 && walk.steps.length <= 4);

  const commandIds = new Set(pkg.contributes.commands.map((c: { command: string }) => c.command));
  assert.ok(commandIds.has("citecheck.openWalkthrough"));
  assert.ok(commandIds.has("citecheck.unlockPro"));
  assert.ok(commandIds.has("citecheck.activateLicense"));

  const builtin = new Set(["workbench.action.files.openFile"]);
  const linked = new Set<string>();
  for (const step of walk.steps) {
    assert.ok(step.id && step.title && step.description);
    assert.ok(step.media?.markdown, `step ${step.id} needs markdown media`);
    const mediaPath = path.join(root, step.media.markdown);
    const body = await fs.readFile(mediaPath, "utf8");
    assert.ok(body.trim().length > 0);
    for (const m of String(step.description).matchAll(/\]\(command:([^)?\s]+)/g)) {
      linked.add(m[1]);
      assert.ok(commandIds.has(m[1]) || builtin.has(m[1]), `unknown command ${m[1]}`);
    }
  }
  assert.ok(linked.has("citecheck.verifyCurrentFile"));
  assert.ok(linked.has("citecheck.unlockPro"));
  assert.ok(linked.has("citecheck.activateLicense"));
  const unlock = walk.steps.find((s: { id: string }) => s.id === "unlockPro");
  assert.ok(unlock.description.includes("Unlock Pro ($15)"));
  assert.ok(unlock.description.includes("Enter License Key"));

  const ignore = await fs.readFile(path.join(root, ".vscodeignore"), "utf8");
  assert.equal(/^media/m.test(ignore), false);
  assert.equal(ignore.split(/\r?\n/).some((l) => l.trim() === "media/**" || l.trim() === "**/*.md"), false);

  const extSrc = await fs.readFile(path.join(root, "src", "extension.ts"), "utf8");
  const activateStart = extSrc.indexOf("export async function activate");
  const activateBody = extSrc.slice(activateStart);
  const openCalls = [...activateBody.matchAll(/openWalkthrough/g)];
  // The only reference is inside the user-invoked command registration.
  assert.equal(openCalls.length, 2); // command id + workbench command string
  assert.ok(activateBody.includes('registerCommand("citecheck.openWalkthrough"'));
  assert.equal(pkg.activationEvents.some((e: string) => e === "*" || e.startsWith("onStartupFinished")), false);
});

test("accuracy: exact-title match with completely different authors is flagged as mismatch (CiteGuard-class collision)", async () => {
  const bib = `@inproceedings{vaswani2017,
  title={Attention Is All You Need},
  author={Vaswani, Ashish and Shazeer, Noam and Parmar, Niki},
  booktitle={NeurIPS},
  year={2017}
}`;
  const parsed = parseBibTeX(bib);
  const mockFetch: typeof fetch = (async () =>
    new Response(
      JSON.stringify({
        message: {
          items: [
            {
              DOI: "10.1007/978-3-030-99999-9_1",
              title: ["Attention Is All You Need"],
              author: [{ given: "John", family: "Otherauthor" }],
              issued: { "date-parts": [[2023]] },
              type: "book-chapter",
            },
          ],
        },
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    )) as unknown as typeof fetch;

  const { results } = await verifyEntries(parsed.entries, { isPro: false, fetchFn: mockFetch, delayMs: 0 });
  assert.equal(results[0].status, "mismatch");
});

test("accuracy: Unicode diacritics (Müller) and Chinese titles are preserved in similarity", async () => {
  const { titleSimilarity, authorOverlap } = await import("../src/verify/similarity");
  assert.equal(authorOverlap("Müller, Rafael and Hinton, Geoffrey", ["Rafael Muller", "Geoffrey Hinton"]), 1);
  assert.ok(titleSimilarity("基于深度学习的机械故障诊断方法综述", "基于深度学习的机械故障诊断方法综述") === 1);
  assert.ok(titleSimilarity("基于深度学习的机械故障诊断方法综述", "基于深度学习的机械故障诊断") > 0.7);
});

test("Free tier says metadata matched and that retractions were not checked; singular hygiene wording", async () => {
  const { finishedSummary } = await import("../src/report/checkSummary");
  const free = { fileName: "refs.bib", totalEntries: 7, checkedOnlineCount: 7, skippedFreeCount: 0, verified: 4, flagged: 3, hygieneIssues: 1, isPro: false };
  const out = formatCheckOutput(free);
  assert.ok(out.includes("Metadata matched: 4"));
  assert.equal(/Verified:/.test(out), false);
  assert.ok(out.includes("Local hygiene issue: 1"));
  assert.ok(out.includes("Retractions were not checked on the Free tier"));
  const done = finishedSummary(free);
  assert.ok(done.includes("4/7 metadata matched"));
  assert.ok(done.includes("1 local hygiene issue."));
  assert.equal(done.includes("hygiene issues"), false);
  assert.ok(done.includes("Retractions were not checked"));
  const pro = { ...free, isPro: true };
  assert.ok(formatCheckOutput(pro).includes("Verified: 4"));
  assert.equal(formatCheckOutput(pro).includes("Retractions were not checked"), false);
  assert.ok(finishedSummary(pro).includes("4/7 verified"));
  assert.ok(formatCheckOutput({ ...free, hygieneIssues: 2 }).includes("Local hygiene issues: 2"));
});
