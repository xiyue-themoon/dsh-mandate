#!/usr/bin/env node
/**
 * 语料契约校验器（「领域可替换三件」之「meta 校验器」）。
 *
 *   node p5-guide/tools/verify-corpus-meta.mjs <corpus.json | domain dir>
 *
 * 目录约定：
 *   p5-guide/corpus/<domain>/corpus.json      ← 语料清单（记录数组）
 *   p5-guide/corpus/<domain>/entries/<file>   ← 条目正文（entry_path 指向它）
 * 「换领域」= 建一个新的 <domain>/ 目录，骨架代码零改动。
 *
 * 每条记录（表 4 三字段）：
 *   entry_path  单条目路径（相对清单所在目录，文件必须存在）
 *   meta        { discipline 学科, source 来源, obtained 取得方式,
 *                 license 授权状态, entered_by 录入人 }
 *   graded_by   { ruler 哪条刻度, result PASS|FAIL }
 *
 * 规则：无 meta 的语料不许进入检索 —— 本器是 fail-closed 闸：
 *   exit 0 = 全部条目合格（可进入检索）
 *   exit 1 = 有被拒条目（逐条打印原因）
 *
 * 零依赖，不调模型，可复跑。
 */
import { readFileSync, existsSync, statSync } from "node:fs";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const META_FIELDS = ["discipline", "source", "obtained", "license", "entered_by"];
const GRADED_RESULTS = new Set(["PASS", "FAIL"]);

function manifestPathOf(input) {
  if (!input) return null;
  const p = resolve(input);
  if (!existsSync(p)) return null;
  return statSync(p).isDirectory() ? join(p, "corpus.json") : p;
}

function isNonEmptyString(v) {
  return typeof v === "string" && v.trim().length > 0;
}

export function verifyCorpus(manifestPath) {
  const out = { ok: false, total: 0, rejected: [], reasons: [] };
  if (!manifestPath || !existsSync(manifestPath)) {
    out.reasons.push(`manifest not found: ${manifestPath}`);
    return out;
  }
  let records;
  try {
    records = JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch (err) {
    out.reasons.push(`manifest is not valid JSON: ${err.message}`);
    return out;
  }
  if (!Array.isArray(records) || records.length === 0) {
    out.reasons.push("manifest must be a non-empty array of records");
    return out;
  }
  out.total = records.length;
  const base = dirname(manifestPath);
  records.forEach((rec, i) => {
    const id = `record[${i}]${rec && rec.entry_path ? ` (${rec.entry_path})` : ""}`;
    const why = [];
    if (!rec || typeof rec !== "object") {
      why.push("record is not an object");
    } else {
      if (!isNonEmptyString(rec.entry_path)) {
        why.push("entry_path missing");
      } else {
        const full = resolve(base, rec.entry_path);
        if (!existsSync(full)) why.push(`entry_path does not exist: ${rec.entry_path}`);
      }
      const meta = rec.meta;
      if (!meta || typeof meta !== "object" || Array.isArray(meta)) {
        why.push("meta missing (无 meta 不许进入检索)");
      } else {
        const missing = META_FIELDS.filter((f) => !isNonEmptyString(meta[f]));
        if (missing.length) why.push(`meta fields missing: ${missing.join(",")}`);
      }
      const gb = rec.graded_by;
      if (!gb || typeof gb !== "object") {
        why.push("graded_by missing");
      } else {
        if (!isNonEmptyString(gb.ruler)) why.push("graded_by.ruler missing");
        if (!GRADED_RESULTS.has(gb.result)) why.push("graded_by.result must be PASS or FAIL");
      }
    }
    if (why.length) out.rejected.push({ id, why });
  });
  out.ok = out.rejected.length === 0;
  return out;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const mp = manifestPathOf(process.argv[2]);
  const res = verifyCorpus(mp);
  if (res.reasons.length) {
    console.log(`REJECTED: ${res.reasons.join("; ")}`);
    process.exit(1);
  }
  console.log(`corpus: ${mp}`);
  console.log(`records: ${res.total} · rejected: ${res.rejected.length}`);
  for (const r of res.rejected) console.log(`  REJECT ${r.id} — ${r.why.join("; ")}`);
  console.log(res.ok ? "RESULT: PASS（全部条目合格，可进入检索）" : "RESULT: REJECTED（有条目不许进入检索）");
  process.exit(res.ok ? 0 : 1);
}
