import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as path from "node:path";

import { parseBibTeX } from "../src/bibtex/parser";
import { verifyEntries } from "../src/verify/verifier";

const FIXTURES_DIR = path.resolve(__dirname, "fixtures");

test("Live Crossref + OpenAlex verification on sample-mixed.bib (Pro mode)", async () => {
  const raw = await fs.readFile(path.join(FIXTURES_DIR, "sample-mixed.bib"), "utf8");
  const parsed = parseBibTeX(raw);
  // Test the first 6 bibliographic entries (entries 7 and 8 are local hygiene duplicate/malformed entries)
  const targetEntries = parsed.entries.slice(0, 6);

  const { results } = await verifyEntries(targetEntries, {
    isPro: true,
    contactEmail: "xiangideal@mail.grokbot.com",
    delayMs: 350,
  });

  const byKey = new Map(results.map((r) => [r.citekey, r]));
  for (const r of results) {
    console.log(`[LIVE] ${r.citekey} => ${r.status} | ${r.message}`);
  }

  assert.equal(byKey.get("lecun2015deep")?.status, "verified", "LeCun 2015 Nature should be verified");
  assert.equal(byKey.get("he2016deep")?.status, "verified", "He 2016 CVPR should be verified");
  assert.equal(byKey.get("mehra2020retracted")?.status, "retracted", "Mehra 2020 Lancet should be flagged retracted");
  assert.equal(byKey.get("devlin2018bert_arxiv")?.status, "arxiv_published_available", "Devlin 2018 BERT arXiv should detect published version");
  assert.equal(byKey.get("hallucinated2025quantum")?.status, "suspected_hallucination", "Fake DOI should be flagged suspected_hallucination");
  assert.equal(byKey.get("mismatch2023wrongdoi")?.status, "mismatch", "Wrong title paired with Nature DOI should be flagged mismatch");
});
