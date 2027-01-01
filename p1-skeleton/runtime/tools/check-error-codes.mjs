#!/usr/bin/env node
/**
 * 词表守门人（H3 · C4）：代码里出现的错误码必须在 附录 A 词表里登记过。
 *
 *   node p1-skeleton/runtime/tools/check-error-codes.mjs
 *
 * 规矩：新增码必须先在本表登记，再进实现。
 * 本脚本扫源码里的 reject("…") 与 code: "…"，逐个比对 error-codes-vocab.json：
 *   - 不在词表 → FAIL（漂移）
 *   - 域前缀不在五域（dispatch·input·process·output·verify）→ FAIL
 * 退出码 0 = 干净；1 = 有漂移（打印 文件:行 code）。
 */
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..", "..", "..");
const vocabPath = join(here, "error-codes-vocab.json");
const vocab = JSON.parse(readFileSync(vocabPath, "utf8"));
const known = new Set(vocab.codes);
const domains = new Set(vocab.domains);

const scanRoots = [
  join(repoRoot, "p1-skeleton", "runtime", "p1"),
  join(repoRoot, "p2-deploy", "dsh-plugins"),
];

function* walk(dir) {
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "archive" || name === "stage") continue;
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) yield* walk(p);
    else if (p.endsWith(".mjs") || p.endsWith(".js")) yield p;
  }
}

const REJECT_RE = /reject\(\s*["'`]([a-z][a-z0-9/-]*)["'`]/g;
const CODE_RE = /(?:^|[^A-Za-z0-9_$])code\s*:\s*["'`]([a-z][a-z0-9/-]*)["'`]/g;

const found = [];
for (const root of scanRoots) {
  for (const file of walk(root)) {
    const src = readFileSync(file, "utf8");
    const lines = src.split(/\r?\n/);
    for (const re of [REJECT_RE, CODE_RE]) {
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(src)) !== null) {
        const code = m[1];
        if (!code.includes("/")) continue;
        const line = src.slice(0, m.index).split(/\r?\n/).length;
        found.push({ code, where: `${relative(repoRoot, file).replace(/\\/g, "/")}:${line}` });
      }
    }
  }
}

const bad = found.filter(({ code }) => {
  if (!known.has(code)) return true;
  return !domains.has(code.split("/")[0]);
});

// 全部词表项都不得是无域前缀的码
const badVocab = vocab.codes.filter((c) => !domains.has(String(c).split("/")[0]));

console.log(`词表：${known.size} 码 / ${domains.size} 域`);
console.log(`源码命中：${found.length} 处，覆盖 ${new Set(found.map((f) => f.code)).size} 个码`);
for (const b of bad) console.log(`  DRIFT ${b.where}  ${b.code}`);
for (const v of badVocab) console.log(`  VOCAB-BAD ${v}`);

const ok = bad.length === 0 && badVocab.length === 0;
console.log(ok ? "RESULT: PASS (all codes registered)" : `RESULT: FAIL (${bad.length + badVocab.length})`);
process.exit(ok ? 0 : 1);
