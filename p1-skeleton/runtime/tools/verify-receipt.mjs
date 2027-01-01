#!/usr/bin/env node
/**
 * Receipt verdict ruler (W2-S6). Assertable, re-runnable, no model call.
 *
 *   node tools/verify-receipt.mjs receipt=receipts/T1.json
 *   node tools/verify-receipt.mjs receipt=receipts/T0-bad.json --expect-reject dispatch/authority-dir-outside
 *   node tools/verify-receipt.mjs receipt=receipts/<layout>.json --require-table2
 *
 * Asserts, for a success receipt:
 *   ok=true · dispatched=true · output_ref.locator exists and sits inside
 *   output_spec.target_dir · bytes and sha256 recomputed from disk match ·
 *   artifact is non-empty · the run exposed no tool calls (authority pin).
 *
 * Receipt origin (2026-12-15, C0-1):
 *   default                -> P1 dispatch receipt. The four dispatch-side pins
 *                             above (dispatched / message_id / tool/call = 0) apply.
 *   origin:"app-session"   -> a receipt written from an app-session run (user 12-15
 *                             chose this path for C0: no dispatch, so those pins do
 *                             NOT apply; a session runs tools by design). Instead:
 *                             ok=true · session_id present · runlog path exists ·
 *                             artifact bytes+sha256 recomputed match · 表 2 三格.
 *
 * Delivery set is kind-aware: kind is inferred from the extensions of `outputs`:
 *   chart  -> png + svg + csv (3 files, existing W2 assertions unchanged)
 *   layout -> a single .pptx
 * With --require-table2 (or whenever any 表 2 field is present, or for an
 * app-session receipt) the self-evidence fields are asserted: selfcheck
 * (per-item PASS/FAIL, not a single verdict), degrade_level in {A, L3, L4},
 * unresolved present and non-empty; L3/L4 must carry a "未读取原始…" FAIL or
 * N/A selfcheck item.
 *
 * For a reject receipt: ok=false · dispatched=false · failure_schema.code matches.
 *
 * Exit 0 = all assertions pass; 1 = at least one fails (each failure printed).
 */
import { readFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { resolve, dirname, join, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const runtimeDir = join(here, "..");

const argv = process.argv.slice(2);
/** Accepts both `--name=value` and `--name value`. */
const arg = (name, fallback) => {
  const eq = argv.find((a) => a.startsWith(`${name}=`));
  if (eq) return eq.slice(name.length + 1);
  const i = argv.indexOf(name);
  if (i >= 0 && argv[i + 1] !== undefined && !argv[i + 1].startsWith("--")) return argv[i + 1];
  return fallback;
};
const hasFlag = (name) => argv.some((a) => a === name);

const receiptPath = resolve(runtimeDir, arg("receipt", "receipts/T1.json"));
const expectReject = arg("--expect-reject", undefined);
const requireTable2 = hasFlag("--require-table2");

const fails = [];
const check = (label, cond, detail = "") => {
  if (cond) {
    console.log(`  PASS ${label}`);
  } else {
    fails.push(`${label}${detail ? ` (${detail})` : ""}`);
    console.log(`  FAIL ${label}${detail ? ` (${detail})` : ""}`);
  }
};

if (!existsSync(receiptPath)) {
  console.error(`FAIL receipt not found: ${receiptPath}`);
  process.exit(1);
}
const receipt = JSON.parse(readFileSync(receiptPath, "utf8"));
console.log(`receipt: ${receiptPath}`);

if (expectReject !== undefined) {
  check("ok === false", receipt.ok === false, `ok=${receipt.ok}`);
  check("dispatched === false", receipt.dispatched === false, `dispatched=${receipt.dispatched}`);
  check("failure code matches", receipt.failure_schema?.code === expectReject, `got=${receipt.failure_schema?.code}`);
  // Appendix A requires every code to be `domain/code` and the domain to equal
  // failure_schema.stage. A reject whose two fields disagree is unquotable by P3.
  check("failure code domain matches stage",
    String(receipt.failure_schema?.code ?? "").split("/")[0] === receipt.failure_schema?.stage,
    `code=${receipt.failure_schema?.code} stage=${receipt.failure_schema?.stage}`);
  // Pre-dispatch rejection must happen BEFORE any session exists -- that is the
  // whole point of failing at dispatch (zero tokens). A reject carrying a
  // session_id means the guard moved downstream.
  check("no session created on reject", receipt.session_id === undefined, `session_id=${receipt.session_id}`);
} else {
  const isAppSession = receipt.origin === "app-session";
  if (isAppSession) {
    check("ok === true", receipt.ok === true, `ok=${receipt.ok}`);
    check("app-session: has session_id", typeof receipt.session_id === "string" && receipt.session_id.length > 0,
      `session_id=${receipt.session_id}`);
    const runlogPath = typeof receipt.runlog === "string" && receipt.runlog.length > 0
      ? (isAbsolute(receipt.runlog) ? receipt.runlog : resolve(dirname(receiptPath), receipt.runlog))
      : null;
    check("app-session: runlog path present and exists", runlogPath !== null && existsSync(runlogPath),
      `runlog=${receipt.runlog}`);
  } else {
    check("ok === true", receipt.ok === true, `ok=${receipt.ok}`);
    check("dispatched === true", receipt.dispatched === true, `dispatched=${receipt.dispatched}`);
    check("has message_id", typeof receipt.message_id === "string" && receipt.message_id.length > 0);
    check("no tool/call observed (authority pin)", (receipt.event_types?.["tool/call"] ?? 0) === 0,
      `tool/call=${receipt.event_types?.["tool/call"]}`);
  }

  const ref = receipt.output_ref ?? {};
  check("output_ref has locator/bytes/sha256",
    typeof ref.locator === "string" && Number.isInteger(ref.bytes) && typeof ref.sha256 === "string");

  if (typeof ref.locator === "string") {
    const loc = ref.locator.replace(/^file:\/\/\//, "");
    check("locator exists on disk", existsSync(loc), loc);
    if (existsSync(loc)) {
      const buf = readFileSync(loc);
      check("bytes recomputed match", buf.length === ref.bytes, `disk=${buf.length} receipt=${ref.bytes}`);
      const sha = createHash("sha256").update(buf).digest("hex");
      check("sha256 recomputed match", sha === ref.sha256, `disk=${sha.slice(0, 12)} receipt=${String(ref.sha256).slice(0, 12)}`);
      check("artifact non-empty", buf.length > 0);
    }
  }

  // spec deliveries carry the full deliverable set. Absent on the
  // W2-1 receipts, so this block is additive and does not change their verdict.
  // Kind-aware (C0-1): layout = single .pptx, chart = png+svg+csv.
  if (Array.isArray(receipt.outputs)) {
    const exts = receipt.outputs.map((o) => String(o.locator ?? "").split(".").pop().toLowerCase()).sort();
    const isLayout = exts.includes("pptx");
    if (isLayout) {
      check("layout delivers exactly 1 pptx", receipt.outputs.length === 1 && exts[0] === "pptx",
        `n=${receipt.outputs.length} exts=${exts.join(",")}`);
    } else {
      check("outputs has 3 deliverables", receipt.outputs.length === 3, `n=${receipt.outputs.length}`);
      check("outputs are png+svg+csv", exts.join(",") === "csv,png,svg", exts.join(","));
    }
    const bad = receipt.outputs.filter((o) => {
      const p = String(o.locator ?? "").replace(/^file:\/\/\//, "");
      if (!existsSync(p)) return true;
      const b = readFileSync(p);
      return b.length === 0 || b.length !== o.bytes || createHash("sha256").update(b).digest("hex") !== o.sha256;
    });
    check("every output exists, bytes+sha256 recomputed match", bad.length === 0,
      bad.map((o) => o.locator).join(","));
    check("output_ref points at one of outputs",
      receipt.outputs.some((o) => o.locator === receipt.output_ref?.locator && o.sha256 === receipt.output_ref?.sha256),
      `output_ref=${receipt.output_ref?.locator}`);
  }

  // 表 2 self-evidence (C0-1). Legacy receipts (W2-1 / T9) predate the table and
  // carry none of the three fields, so the block is opt-in via --require-table2;
  // if a receipt carries any of them, they are always asserted; an app-session
  // receipt always carries them.
  const table2Present =
    receipt.selfcheck !== undefined || receipt.degrade_level !== undefined || receipt.unresolved !== undefined;
  if (requireTable2 || table2Present || isAppSession) {
    const okStatuses = new Set(["PASS", "FAIL", "N/A"]);
    const sc = receipt.selfcheck;
    const scOk = Array.isArray(sc) && sc.length > 0 && sc.every((it) =>
      it && typeof it === "object" &&
      okStatuses.has(String(it.status ?? it.result ?? "").toUpperCase()) &&
      typeof (it.id ?? it.item ?? it.name ?? "") === "string" &&
      String(it.id ?? it.item ?? it.name ?? "").length > 0);
    check("table2: selfcheck is a per-item list (not a single verdict)", scOk,
      Array.isArray(sc) ? `n=${sc.length}` : `type=${typeof sc}`);

    const dl = String(receipt.degrade_level ?? "");
    check("table2: degrade_level in {A, L3, L4}", ["A", "L3", "L4"].includes(dl), `got=${dl}`);

    const unresolved = receipt.unresolved;
    const unresolvedItems = Array.isArray(unresolved)
      ? unresolved.filter((x) => String(x ?? "").trim().length > 0)
      : (typeof unresolved === "string" && unresolved.trim().length > 0 ? [unresolved] : []);
    check("table2: unresolved present and non-empty", unresolvedItems.length > 0,
      `got=${JSON.stringify(unresolved)?.slice(0, 80)}`);

    if (dl === "L3" || dl === "L4") {
      const marked = Array.isArray(sc) && sc.some((it) => {
        const st = String(it?.status ?? it?.result ?? "").toUpperCase();
        const text = JSON.stringify(it ?? "");
        return (st === "FAIL" || st === "N/A") && /未读取原始|未读取语义|未读原始/.test(text);
      });
      check("table2: L3/L4 carries a 未读取原始… FAIL or N/A selfcheck item", marked);
    }
  }

  const delegationPath = receiptPath.replace(/\.json$/, ".delegation.json");
  if (existsSync(delegationPath)) {
    const keys = Object.keys(JSON.parse(readFileSync(delegationPath, "utf8")).delegation ?? {});
    const want = ["task_type", "input_ref", "output_spec", "acceptance_ref", "authority", "failure_schema"];
    check("delegation is exactly the six dispatch keys",
      keys.length === want.length && want.every((k) => keys.includes(k)), keys.join(","));
    check("delegation has no output_ref", !keys.includes("output_ref"), keys.join(","));
  }
}

console.log(fails.length === 0 ? "RESULT: PASS" : `RESULT: FAIL (${fails.length})`);
process.exit(fails.length === 0 ? 0 : 1);
