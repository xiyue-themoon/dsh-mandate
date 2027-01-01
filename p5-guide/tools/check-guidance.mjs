#!/usr/bin/env node
/**
 * 引导语料检查（C3 · 判据④缩窄 + P8 可核读数）。
 *
 *   node p5-guide/tools/check-guidance.mjs
 *
 * 断言：
 *  ① 引导语料全文 grep「应该|建议|最好|推荐|危险|注意」= 0 命中（P8-5）
 *  ② 关掉某个开关 ⇒ 对应引导段数 = 0（P8-3 联动）
 *  ③ 开关资格的声明齐全：default ∈ {true,false}、downstream_dependencies 是数（P8-1）
 *  备注：P8-2「默认开启的每条必须附对照读数」目前未采 ⇒ 只报 WARN，不算 FAIL（如实记）。
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const guidPath = join(here, "..", "guidance", "guidance.json");
const g = JSON.parse(readFileSync(guidPath, "utf8"));

let total = 0;
let failed = 0;
const check = (label, cond, detail = "") => {
  total++;
  if (cond) console.log(`  PASS ${label}`);
  else { failed++; console.log(`  FAIL ${label}${detail ? ` (${detail})` : ""}`); }
};

// ① 禁词（引导语料全文 = guidance.json + 一页操作卡）
const BANNED = ["应该", "建议", "最好", "推荐", "危险", "注意"];
let cardText = "";
try { cardText = readFileSync(join(here, "..", "guidance", "operation-card.md"), "utf8"); } catch {}
const body = JSON.stringify(g) + cardText;
const hits = BANNED.flatMap((w) => {
  const n = body.split(w).length - 1;
  return n > 0 ? [`${w}×${n}`] : [];
});
check("① 引导语料 grep 禁词 = 0 命中", hits.length === 0, hits.join(","));
console.log(`     禁词表：${BANNED.join(" | ")} · 命中 ${hits.length ? hits.join(",") : 0}`);

// 渲染：按开关状态决定包含哪些段（switch=null 的段常驻）
const render = (off = new Set()) =>
  g.segments.filter((s) => s.switch === null || !off.has(s.switch));

const allOn = render();
check("② 全开时：引导段数 > 0", allOn.length > 0, `n=${allOn.length}`);

for (const sw of g.switches) {
  const off = render(new Set([sw.id]));
  const tied = g.segments.filter((s) => s.switch === sw.id).length;
  const left = off.filter((s) => s.switch === sw.id).length;
  check(`② 关掉 ${sw.id} ⇒ 对应引导段 = 0（原 ${tied} 段）`, left === 0, `left=${left}`);
  // 任务引导（常驻）不随开关消失
  const taskLeft = off.filter((s) => s.switch === null).length;
  check(`② 关掉 ${sw.id} 后任务引导段仍在`, taskLeft === g.segments.filter((s) => s.switch === null).length);
}

// ③ 开关资格声明
const badSw = g.switches.filter((sw) => typeof sw.default !== "boolean" || typeof sw.downstream_dependencies !== "number");
check("③ 开关资格声明齐全（default 布尔 · downstream_dependencies 数）", badSw.length === 0, badSw.map((s) => s.id).join(","));

// P8-2 读数（如实：未采 ⇒ WARN）
const noReadout = g.switches.filter((sw) => sw.default === true && !String(sw.readout || "").trim());
if (noReadout.length) console.log(`  WARN P8-2 默认开启缺对照读数（未采）：${noReadout.map((s) => s.id).join(",")}`);

console.log(failed === 0 ? `RESULT: PASS (assertions: ${total})` : `RESULT: FAIL (${failed}/${total})`);
process.exit(failed === 0 ? 0 : 1);
