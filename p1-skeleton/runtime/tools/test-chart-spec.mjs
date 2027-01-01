#!/usr/bin/env node
/**
 * chart-spec 判据尺（S2）：正例 1 + 反例 6，全部构造在内存里，不依赖外部文件。
 *
 *   node tools/test-chart-spec.mjs [csv]
 *
 * 反例逐条对应 docs/W2-chart-spec.md §四 的拒绝理由；任一断言失败即 exit 1。
 */
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { validateChartSpec } from "./chart-spec.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const runtimeDir = join(here, "..");
const csvPath = resolve(runtimeDir, process.argv[2] ?? "tasks/in/lr-decay-loss.csv");

const buf = readFileSync(csvPath);
const inputSha = createHash("sha256").update(buf).digest("hex");
const lines = buf.toString("utf8").trimEnd().split(/\r?\n/);
const header = lines[0].split(",");
const rows = lines.slice(1).map((l) => l.split(","));

let fails = 0;
const expectClean = (label, spec) => {
  const errs = validateChartSpec(spec, { header, rows, inputSha });
  if (errs.length === 0) console.log(`  PASS ${label}`);
  else { fails++; console.log(`  FAIL ${label} — unexpected: ${errs.join(" ; ")}`); }
};
const expectReject = (label, spec, mustMention) => {
  const errs = validateChartSpec(spec, { header, rows, inputSha });
  const hit = errs.some((e) => e.includes(mustMention));
  if (errs.length > 0 && hit) console.log(`  PASS ${label} — 拒: ${errs[0]}`);
  else { fails++; console.log(`  FAIL ${label} — 期望拒绝且提到 ${JSON.stringify(mustMention)}，实际 ${JSON.stringify(errs)}`); }
};

const base = () => ({
  spec_version: "1.0",
  kind: "line",
  title: "学习率衰减对比：每轮训练损失",
  x: { column: "epoch", label: "训练轮次 (epoch)", scale: "linear" },
  y: { column: "loss", label: "损失 (0.5·MSE)", scale: "log" },
  series: {
    column: "series",
    include: ["fixed_eta", "decay_eta"],
    labels: { fixed_eta: "固定 η = 0.1", decay_eta: "衰减 η（每 50 轮 ×0.7）" },
  },
  style: { width_in: 7, height_in: 4.2, dpi: 160, grid: true },
  source: { input: "lr-decay-loss.csv", input_sha256: inputSha },
});

console.log(`csv: ${csvPath} sha256=${inputSha.slice(0, 12)}… rows=${rows.length}`);

expectClean("正例：完整合法 spec", base());

expectReject("反例：series 缺失", (() => { const s = base(); delete s.series; return s; })(), "series");
expectReject("反例：未知列", (() => { const s = base(); s.y.column = "mse"; return s; })(), "CSV 无此列");
expectReject("反例：非法刻度", (() => { const s = base(); s.y.scale = "symlog"; return s; })(), "scale");
expectReject("反例：include 不在取值域", (() => { const s = base(); s.series.include = ["fixed_eta", "sgd_momentum"]; return s; })(), "不在 CSV");
expectReject("反例：input_sha256 不匹配", (() => { const s = base(); s.source.input_sha256 = "0".repeat(64); return s; })(), "input_sha256");
expectReject("反例：抄数（data 数组）", (() => { const s = base(); s.data = [{ epoch: 1, loss: 902.0 }]; return s; })(), "forbidden key");
expectReject("反例：抄数（长数值数组）", (() => { const s = base(); s.y.samples = [1, 2, 3, 4, 5, 6, 7, 8, 9]; return s; })(), "numeric array of length");

console.log(fails === 0 ? "RESULT: PASS" : `RESULT: FAIL (${fails})`);
process.exit(fails === 0 ? 0 : 1);
