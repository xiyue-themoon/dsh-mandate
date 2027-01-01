#!/usr/bin/env node
/**
 * 语料契约校验器的两极测试（C2 · 判据③）：
 *   ① 合法 meta 样本 → 通过（exit 0）
 *   ② 缺 meta 样本 → 被拒（exit 1，原因含 "meta missing"）
 *
 *   node p5-guide/tools/test-corpus-meta.mjs
 */
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const validator = join(here, "verify-corpus-meta.mjs");
const okSample = join(root, "corpus", "samples", "ok-domain");
const badSample = join(root, "corpus", "samples", "no-meta-domain");

let total = 0;
let failed = 0;
const check = (label, cond, detail = "") => {
  total++;
  if (cond) console.log(`  PASS ${label}`);
  else {
    failed++;
    console.log(`  FAIL ${label}${detail ? ` (${detail})` : ""}`);
  }
};

const run = (target) => spawnSync(process.execPath, [validator, target], { encoding: "utf8" });

const a = run(okSample);
check("① 合法 meta 样本 → exit 0", a.status === 0, `status=${a.status}`);
check("① 合法 meta 样本 → RESULT: PASS", String(a.stdout).includes("RESULT: PASS"));

const b = run(badSample);
check("② 缺 meta 样本 → exit 1", b.status === 1, `status=${b.status}`);
check("② 缺 meta 样本 → 原因含 meta missing", String(b.stdout).includes("meta missing"));
check("② 缺 meta 样本 → RESULT: REJECTED", String(b.stdout).includes("RESULT: REJECTED"));

console.log(failed === 0 ? `RESULT: PASS (assertions: ${total})` : `RESULT: FAIL (${failed}/${total})`);
process.exit(failed === 0 ? 0 : 1);
