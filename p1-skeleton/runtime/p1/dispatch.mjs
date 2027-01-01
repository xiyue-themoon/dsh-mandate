#!/usr/bin/env node
/**
 * P1 dispatch client — the W2 trigger path.
 *
 *   tasks/inbox/<task-id>.json  (task file: in-repo, hand-written sample)
 *     -> P1 validation (task_type enum / authority / target_dir containment)
 *     -> 委任书 (the six dispatch keys; `output_ref` must NOT appear)
 *     -> spawn ./p1-host.mjs, initialize + session/prompt (a real DSH session)
 *     -> worker persists the artifact inside output_spec.target_dir
 *     -> receipt receipts/<task-id>.json  (file-level, assertable)
 *
 * Exit codes: 0 dispatched + receipt written; 2 dispatch rejected (Appendix A
 * code in the receipt); 3 runtime failure after dispatch.
 *
 * Env: DEEPSEEK_API_KEY must be present for the model call (never written to disk).
 */
import { spawn, spawnSync } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve, relative, isAbsolute, basename } from "node:path";
import { readFileSync, writeFileSync, mkdirSync, existsSync, createWriteStream, copyFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { validateChartSpec } from "../tools/chart-spec.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const runtimeDir = join(here, "..");

const TASK_TYPES = new Set(["render", "layout", "chart", "convert"]);
const PROVIDER = process.env.PPA_PROVIDER ?? "deepseek-official";
const MODEL = process.env.PPA_MODEL ?? "deepseek-flash";

const argv = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : fallback;
};

const taskPath = opt("--task", join(runtimeDir, "tasks", "inbox", "T1.json"));
const waitSec = Number(opt("--wait", "120"));
const id = opt("--task-id", undefined);
// Validation-only mode (B1′ testable at zero cost): run every pre-dispatch check,
// write the delegation sidecar, print the resolved tool face, then stop before any
// session is created. No API key needed, no model call, no tokens.
const dryRun = argv.includes("--dry-run");

const say = (s) => process.stderr.write(`${s}\n`);
const die = (code, msg) => {
  say(msg);
  process.exit(code);
};

const writeJson = (p, obj) => {
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, JSON.stringify(obj, null, 2) + "\n", "utf8");
};

/** Path -> receipt-side artifact handle (the Appendix A `output_ref` shape). */
const toOutRef = (p) => {
  if (!existsSync(p)) die(3, `FAIL receipt: expected artifact missing: ${p}`);
  const buf = readFileSync(p);
  return { locator: `file:///${p.replace(/\\/g, "/")}`, bytes: buf.length, sha256: sha256(buf) };
};

/** Normalize a filesystem path for containment checks (case-insensitive on win32). */
const normPath = (p) => resolve(p).replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
const inside = (child, parent) => {
  const c = normPath(child);
  const p = normPath(parent);
  return c === p || c.startsWith(`${p}/`);
};

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

// ---------------------------------------------------------------- load + validate
if (!existsSync(taskPath)) die(2, `FAIL task-file: not found: ${taskPath}`);
let task;
try {
  task = JSON.parse(readFileSync(taskPath, "utf8"));
} catch (err) {
  die(2, `FAIL task-file: unparseable: ${err.message}`);
}

const taskId = id ?? task.task_id ?? `t-${Date.now()}`;

// ------------------------------------------------------- human-form task file
// A person writing a task should not have to hand-write the six keys: sha256,
// target_dir containment and the sandbox defaults are P1's job. Short form:
//   { task_id, task_type, input, out_dir, accept, tools }
// Canonical form (any of input_ref/output_spec present) passes through untouched.
const TASK_KIND = { chart: "chart-data", render: "render", layout: "layout", convert: "converted" };
if (task.input_ref === undefined && task.output_spec === undefined) {
  const inPath = typeof task.input === "string" ? resolve(task.input) : undefined;
  const outDir = resolve(task.out_dir ?? join(runtimeDir, "tasks", "out"));
  const sha = inPath !== undefined && existsSync(inPath) ? sha256(readFileSync(inPath)) : undefined;
  const format = task.format ?? "json";
  const stem = inPath !== undefined ? basename(inPath).replace(/\.[^.]+$/, "") : `task-${taskId}`;
  // `deliver: "chart-spec"` switches the artifact to the deterministic
  // renderer path (model emits a chart-spec, P1 renders png+svg+csv). The naming
  // carries no extension because the renderer emits three files from one stem.
  const specMode = task.deliver === "chart-spec";
  task = {
    ...task,
    input_ref:
      inPath === undefined
        ? undefined
        : {
            path: inPath.replace(/\\/g, "/"),
            ...(sha === undefined ? {} : { sha256: sha }),
            origin: task.origin ?? "user",
            user_id: task.user_id ?? process.env.USERNAME ?? "user",
          },
    output_spec: {
      kind: specMode ? "chart" : TASK_KIND[task.task_type] ?? "artifact",
      // The deliverable FORM lives in its own key: `kind` already means
      // "chart family" inside the chart-spec itself, and putting "chart-spec" in
      // `kind` made the model copy it into spec.kind (observed 2026-11-19 run2,
      // rejected by the contract check). Two namespaces, two keys.
      ...(specMode ? { deliver: "chart-spec" } : {}),
      format: specMode ? "svg" : format,
      naming: specMode ? `${stem}.chart.${"${task_id}"}` : `${stem}.${task.task_type}.${"${task_id}"}.${format}`,
      target_dir: outDir.replace(/\\/g, "/"),
    },
    acceptance_ref: task.accept ?? task.acceptance_ref,
    authority: {
      dirs: [...new Set([inPath === undefined ? outDir : dirname(inPath), outDir])].map((p) =>
        p.replace(/\\/g, "/"),
      ),
      tools: task.tools ?? ["read"],
      sandbox_mode: "workspace-write",
      approval: "never",
      session: "new",
    },
    failure_schema: task.failure_schema ?? {
      stage: "process",
      code: "process/unparseable",
      partial: { last_committed_seq: 0, artifacts: [] },
      resumable: false,
    },
  };
  say("PASS normalize: human-form task file -> 六键委任书字段");
}

// A dry-run must never clobber a real receipt. Reject paths
// (e.g. input/unparseable) write a receipt too, and those runs used to land on
// `<taskId>.json`, destroying a previously PASSing sample. Dry-run receipts now
// go to `<taskId>.dryrun.json`.
const receiptPath = join(runtimeDir, "receipts", dryRun ? `${taskId}.dryrun.json` : `${taskId}.json`);
const reject = (code, detail, extra = {}) => {
  const receipt = {
    task_id: taskId,
    ok: false,
    dispatched: false,
    failure_schema: {
      stage: code.split("/")[0],
      code,
      detail,
      partial: { last_committed_seq: 0, artifacts: [] },
      resumable: false,
      ...extra,
    },
    checked_at: new Date().toISOString(),
  };
  writeJson(receiptPath, receipt);
  say(`REJECT ${code}: ${detail}`);
  say(`receipt: ${receiptPath}`);
  process.exit(2);
};

// 1) task_type — runtime checks the four-value enum only (G2 乙)
if (task.task_type === undefined) reject("dispatch/task_type-missing", "task_type is required");
if (!TASK_TYPES.has(task.task_type))
  reject("dispatch/task_type-unknown", `task_type=${JSON.stringify(task.task_type)} not in ${[...TASK_TYPES].join("|")}`);

// 2) authority — never inherited by default
if (task.authority === undefined || task.authority === null)
  reject("dispatch/authority-missing", "authority is required (no default inheritance)");
if (!Array.isArray(task.authority.dirs) || task.authority.dirs.length === 0)
  reject("dispatch/authority-missing", "authority.dirs must be a non-empty array");

// 3) output_spec.target_dir ⊆ authority.dirs — blocked before dispatch, not at runtime
if (task.output_spec === undefined || typeof task.output_spec.target_dir !== "string")
  reject("dispatch/authority-missing", "output_spec.target_dir is required");
const targetDir = resolve(task.output_spec.target_dir);
if (!task.authority.dirs.some((d) => inside(targetDir, d)))
  reject(
    "dispatch/authority-dir-outside",
    `target_dir=${targetDir} not inside authority.dirs=${JSON.stringify(task.authority.dirs)}`,
  );

// 4) output_ref must not appear at dispatch time (G1 乙)
if ("output_ref" in task)
  reject("dispatch/output-ref-forbidden", "output_ref belongs to the receipt side; P1 must not pre-decide it");

// 5) acceptance_ref
if (task.acceptance_ref === undefined)
  reject("verify/acceptance-absent", "acceptance_ref is required (null only with an explicit unresolved note)");

// 6) authority.tools -> official tool namespace (G3). The W1 sample v2 still
//    carries legacy aliases (read_file / write_file / run_code); they are mapped
//    LOUDLY rather than silently, and `run_code` is dropped because it is the
//    reserved PTC presentation transport that tools.restrict() refuses to name.
// Map the pinned tool list onto the config gates that actually register tools
// (cordis.yml reads these). Anything not in the grantable set stays closed.
// Hoisted above the tool-name check: the pre-dispatch validator needs it to tell
// "gateable" from "official but ungateable" (B1′ three-state, see below).
const TOOL_ENV = {
  read: "PPA_TOOL_READ",
  write: "PPA_TOOL_WRITE",
  edit: "PPA_TOOL_EDIT",
  read_image: "PPA_TOOL_READ_IMAGE",
  // Shell face: cordis.yml gates BOTH dsh-tool-bash-persistent and
  // dsh-tool-pwsh-persistent on a single PPA_TOOL_SHELL switch (line ~152), but
  // dispatch never set it -- so a delegation pinning pwsh/bash was silently
  // state-② ("official but ungateable") while the gate actually existed.
  // Found 2026-11-19 while building the three-state check; wiring it makes
  // README's "pwsh is gateable" claim true instead of aspirational.
  bash: "PPA_TOOL_SHELL",
  pwsh: "PPA_TOOL_SHELL",
};

// Official tool-name universe (B1′ three-state check, user ruling 2026-11-19).
// Derived on 2026-11-19 from the tool packages shipped in
// node_modules/@deepseek-ai (one `name:` literal per tool, read from each
// package's lib/index.js):
//   dsh-tool-fs                    read / write / edit / apply_patch / read_image
//   dsh-tool-working-directory     working_directory
//   dsh-tool-office                office_convert / office_recalculate / office_render
//   dsh-tool-present               present
//   dsh-tool-todo                  todo_write
//   dsh-tool-schedule              schedule_create / schedule_edit / schedule_list / schedule_view
//   dsh-tool-ask-user              ask_user_question
//   dsh-tool-bash-persistent       bash
//   dsh-tool-pwsh-persistent       pwsh
//   dsh-tool-workspace-dependencies load_workspace_dependencies
// A name outside BOTH this set and TOOL_ENV is rejected before dispatch
// (`dispatch/authority-tool-unknown`, Appendix A). A name inside this set but
// not gateable (e.g. working_directory) stays WARN-and-dispatch = state ②.
// NOTE: cordis.yml currently mounts only tool-fs + tool-working-directory, so
// most of the names above are "official yet not mounted here" -- still state ②,
// never silently treated as granted.
const OFFICIAL_TOOL_NAMES = new Set([
  "read", "write", "edit", "apply_patch", "read_image",
  "working_directory",
  "office_convert", "office_recalculate", "office_render",
  "present", "todo_write",
  "schedule_create", "schedule_edit", "schedule_list", "schedule_view",
  "ask_user_question", "bash", "pwsh", "load_workspace_dependencies",
]);

const TOOL_ALIASES = { read_file: "read", write_file: "write", edit_file: "edit" };
const rawTools = task.authority.tools;
if (!Array.isArray(rawTools) || rawTools.length === 0)
  reject("dispatch/authority-missing", "authority.tools must be a non-empty array (no default inheritance)");

const officialTools = [];
const aliased = [];
for (const name of rawTools) {
  if (name === "run_code") {
    say('WARN authority.tools: "run_code" is the reserved PTC presentation transport and cannot be restricted -> dropped');
    continue;
  }
  const mapped = TOOL_ALIASES[name] ?? name;
  if (mapped !== name) aliased.push(`${name}->${mapped}`);
  if (!officialTools.includes(mapped)) officialTools.push(mapped);
}
if (aliased.length > 0)
  say(`WARN authority.tools: legacy alias ${aliased.join(", ")} (contract fix pending user decision)`);
if (officialTools.length === 0)
  reject("dispatch/authority-missing", "authority.tools resolves to an empty tool face");

// 6b) B1′ three-state check (user ruling 2026-11-19): a name that is neither
//     gateable nor part of the official namespace cannot be granted, so a task
//     pinning it would run with a tool face narrower than its delegation says --
//     the receipt would record a capability the worker never had. Reject instead.
//     State ② (official but ungateable) is NOT rejected here; it stays a WARN at
//     the gating step below, which is the pre-existing behaviour.
const unknownTools = officialTools.filter((n) => !(n in TOOL_ENV) && !OFFICIAL_TOOL_NAMES.has(n));
if (unknownTools.length > 0)
  reject(
    "dispatch/authority-tool-unknown",
    `authority.tools has name(s) outside the official tool namespace: ${unknownTools.join(", ")}`,
  );

// ---------------------------------------------------------------- input (inlined)
// The pinned tool face is empty this round, so P1 inlines the input content and
// verifies input_ref.sha256 before the session starts (Appendix A `input/*`).
let inputText = "";
if (task.input_ref !== undefined) {
  if (typeof task.input_ref.path !== "string") reject("input/missing", "input_ref.path is required");
  if (!existsSync(task.input_ref.path)) reject("input/missing", `input_ref.path not found: ${task.input_ref.path}`);
  const buf = readFileSync(task.input_ref.path);
  const got = sha256(buf);
  if (task.input_ref.sha256 !== undefined && got !== task.input_ref.sha256)
    reject("input/hash-mismatch", `sha256 ${got} != input_ref.sha256 ${task.input_ref.sha256}`);
  if (task.input_ref.origin !== undefined && !["user", "p5", "p4"].includes(task.input_ref.origin))
    reject("input/origin-unknown", `origin=${JSON.stringify(task.input_ref.origin)} not in user|p5|p4`);
  inputText = buf.toString("utf8");
}

// ------------------------------------------------- 最小暴露
// 2026-11-20 用户裁「走乙」。原链路把整份 CSV 拼进 prompt（inputText），
// 每一行都经 API 外发。现链路：inputText 只留给本机渲染器，模型看到的是
// promptText —— 按任务类型最小化的结果，并逐次写披露清单。
//   chart-spec：渲染在本机、spec 里不许有数值，模型只需要列名
//               与数值范围 ⇒ 发送 0 个数据点，只发统计摘要。
//   其它类型：等距降采样到 N 点（默认 50），超 max_bytes 直接拒绝。
const D20_POINTS_DEFAULT = 50;
const D20_MAX_BYTES_DEFAULT = 65536;

/** 简单逗号 CSV → { header, rows }。不支持带引号字段（设计如此）。 */
function parseCsvLoose(raw) {
  const lines = raw.split(/\r?\n/).filter((l) => l.trim() !== "");
  if (lines.length < 2) return null;
  const header = lines[0].split(",").map((s) => s.trim());
  const rows = lines.slice(1).map((l) => l.split(",").map((s) => s.trim()));
  return { header, rows };
}

/** 等距取样，始终保留首尾。 */
function evenPick(arr, k) {
  if (k <= 0) return [];
  if (k >= arr.length) return arr.map((v, i) => [i, v]);
  if (k === 1) return [[arr.length - 1, arr[arr.length - 1]]];
  const out = [];
  for (let i = 0; i < k; i += 1) out.push([Math.round((i * (arr.length - 1)) / (k - 1)), arr[Math.round((i * (arr.length - 1)) / (k - 1))]]);
  return out;
}

/** 构造模型可见的最小载荷。不含任何文件路径。 */
function buildMinimalPayload(raw, points) {
  const parsed = parseCsvLoose(raw);
  if (parsed === null) return null;
  const { header, rows } = parsed;
  const num = (v) => {
    if (v === "" || v === undefined) return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  };
  const sIdx = header.findIndex((h) => /^(series|group|name|label)$/i.test(h));
  const groups = new Map();
  rows.forEach((r, i) => {
    const key = sIdx >= 0 ? r[sIdx] : "__all__";
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ i, cells: r });
  });
  const keys = [...groups.keys()];
  const perGroup = keys.length > 0 ? Math.max(points > 0 ? 1 : 0, Math.floor(points / keys.length)) : 0;
  const samples = [];
  let full = true;
  for (const key of keys) {
    const list = groups.get(key);
    if (perGroup === 0) {
      full = false;
      continue;
    }
    const picked = evenPick(list, perGroup);
    if (picked.length < list.length) full = false;
    for (const [, item] of picked) {
      const obj = {};
      header.forEach((h, i) => {
        const n = num(item.cells[i]);
        obj[h] = n === null ? item.cells[i] : n;
      });
      samples.push(obj);
    }
  }
  const stats = {};
  header.forEach((h, i) => {
    const vals = rows.map((r) => num(r[i])).filter((v) => v !== null);
    if (vals.length === 0) {
      stats[h] = { kind: "text", distinct: [...new Set(rows.map((r) => r[i]))].slice(0, 20) };
      return;
    }
    const sum = vals.reduce((a, b) => a + b, 0);
    stats[h] = {
      kind: "number",
      min: Math.min(...vals),
      max: Math.max(...vals),
      mean: sum / vals.length,
      count: vals.length,
    };
  });
  return {
    source_rows: rows.length,
    source_bytes: Buffer.byteLength(raw),
    columns: header,
    series_column: sIdx >= 0 ? header[sIdx] : null,
    groups: keys,
    stats,
    samples,
    full,
    note: points === 0 ? "stats only; no data rows were sent" : "downsampled",
  };
}

/** 委任书进 prompt 前脱敏：去掉绝对路径。 */
function redactDelegation(d) {
  const out = JSON.parse(JSON.stringify(d));
  if (out.input_ref !== undefined && out.input_ref !== null) {
    out.input_ref = {
      // 逻辑名，不是路径：模型要靠它填 spec.source.input（不许出现绝对路径）
      name: typeof out.input_ref.path === "string" ? basename(out.input_ref.path) : null,
      sha256: out.input_ref.sha256 ?? null,
      bytes: Buffer.byteLength(inputText),
      origin: out.input_ref.origin,
    };
  }
  if (out.output_spec !== undefined && out.output_spec !== null) delete out.output_spec.target_dir;
  if (out.authority !== undefined && out.authority !== null) delete out.authority.dirs;
  return out;
}

let promptText = inputText;
if (inputText.length > 0 && task.minimize !== false) {
  const cfg = { points: D20_POINTS_DEFAULT, max_bytes: D20_MAX_BYTES_DEFAULT, ...(task.minimize || {}) };
  const pointsForThisTask = task.output_spec?.deliver === "chart-spec" ? 0 : cfg.points;
  const built = buildMinimalPayload(inputText, pointsForThisTask);
  if (built === null) reject("input/unparseable", "input could not be minimized (needs a header + >=1 row)");
  const json = JSON.stringify(built, null, 2);
  const bytesOut = Buffer.byteLength(json);
  if (bytesOut > cfg.max_bytes)
    reject("input/oversize", `minimized prompt payload ${bytesOut} B > max_bytes ${cfg.max_bytes}; refusing to dispatch`);
  promptText = json;
  writeJson(join(runtimeDir, "receipts", `${taskId}.disclosure.json`), {
    task_id: taskId,
    at: new Date().toISOString(),
    task_type: task.task_type,
    policy: { points: pointsForThisTask, max_bytes: cfg.max_bytes, full: built.full },
    sent: {
      rows: built.samples.length,
      bytes: bytesOut,
      est_tokens: Math.ceil(bytesOut / 3),
      fields: built.columns,
    },
    withheld: {
      source_rows: built.source_rows,
      source_bytes: built.source_bytes,
      rows_withheld: built.source_rows - built.samples.length,
    },
    path_redaction: true,
  });
  say(
    `PASS d20: sent ${built.samples.length}/${built.source_rows} rows, ${bytesOut} B (src ${built.source_bytes} B), full=${built.full}`,
  );
}

// ---------------------------------------------------------------- 委任书 (six keys)
const delegation = {
  task_type: task.task_type,
  input_ref: task.input_ref,
  output_spec: task.output_spec,
  acceptance_ref: task.acceptance_ref,
  authority: task.authority,
  failure_schema: task.failure_schema ?? {
    stage: "process",
    code: "process/unparseable",
    partial: { last_committed_seq: 0, artifacts: [] },
    resumable: false,
  },
};
writeJson(join(runtimeDir, "receipts", `${taskId}.delegation.json`), { task_id: taskId, delegation });
say(`PASS p1-validation: 6 keys, target_dir inside authority.dirs`);

// ---------------------------------------------------------------- runtime session
if (!dryRun && !process.env.DEEPSEEK_API_KEY) die(3, "FAIL runtime: DEEPSEEK_API_KEY is not set in the environment");

const sessionId = `${taskId}-${Date.now()}`;
const runlogPath = join(runtimeDir, "receipts", `${taskId}.runlog.jsonl`);
// dry-run must not leave a stub runlog behind, so the stream is only opened for real runs
const runlog = dryRun
  ? { write: () => {}, end: () => {} }
  : (mkdirSync(dirname(runlogPath), { recursive: true }), createWriteStream(runlogPath, { flags: "w" }));

// Prelude to the gating step: every gate starts closed, then opened only for the
// names the delegation pinned. State ② names (official, no gate here) land in
// `ungrantable` and are reported -- they are never silently treated as granted.
// (TOOL_ENV itself is declared above, before the tool-name check -- B1′ needs it.)
const toolEnv = Object.fromEntries(Object.values(TOOL_ENV).map((k) => [k, "0"]));
const ungrantable = [];
for (const name of officialTools) {
  const key = TOOL_ENV[name];
  if (key === undefined) ungrantable.push(name);
  else toolEnv[key] = "1";
}
if (ungrantable.length > 0)
  say(`WARN authority.tools: ${ungrantable.join(", ")} 不在可门控集合（${Object.keys(TOOL_ENV).join("|")}）-> 未开放（回执 authority_tools 属期望值，非实际能力）`);

if (dryRun) {
  const opened = Object.entries(toolEnv).filter(([, v]) => v === "1").map(([k]) => k);
  say(`PASS dry-run: requested tool face = ${JSON.stringify(officialTools)}`);
  say(`PASS dry-run: gateable (state 1)    = ${JSON.stringify(opened)}`);
  say(`PASS dry-run: ungateable (state 2)  = ${JSON.stringify(ungrantable)}`);
  say(`delegation sidecar: ${join(runtimeDir, "receipts", `${taskId}.delegation.json`)}`);
  // check hook: prints exactly what the model would be shown, so a
  // `grep -i 'c:\\|/users/'` over it must come back empty.
  if (argv.includes("--print-prompt")) {
    say("--- PROMPT: delegation (redacted) ---");
    say(JSON.stringify(redactDelegation(delegation), null, 2));
    say("--- PROMPT: input payload ---");
    say(promptText);
    say("--- PROMPT END ---");
  }
  say("dry-run: no session created, no tokens spent");
  process.exit(0);
}

const child = spawn(process.execPath, [join(runtimeDir, "p1-host.mjs"), "cordis.yml"], {
  cwd: runtimeDir,
  env: { ...process.env, PPA_AUTHORITY_TOOLS: officialTools.join(","), ...toolEnv },
  stdio: ["pipe", "pipe", "pipe"],
});
child.stderr.on("data", (b) => {
  runlog.write(JSON.stringify({ stream: "host-stderr", line: String(b) }) + "\n");
});

let nextId = 1;
const pending = new Map();
const send = (method, params) => {
  const rid = nextId++;
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: rid, method, params }) + "\n");
  return new Promise((res, rej) => pending.set(rid, { res, rej }));
};

let running = false;
let idle = false;
const assistantText = [];
const eventTypes = new Map();

const collectText = (node, out) => {
  if (node === null || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const v of node) collectText(v, out);
    return;
  }
  if (typeof node.text === "string" && (node.type === "text" || node.type === undefined)) out.push(node.text);
  for (const v of Object.values(node)) collectText(v, out);
};

const rl = createInterface({ input: child.stdout });
rl.on("line", (line) => {
  if (!line.trim()) return;
  runlog.write(line + "\n");
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  if (msg.id !== undefined && msg.method !== undefined) {
    // server -> client request; authority is pinned in cordis.yml, so approvals are refused here
    const result = msg.method === "approval/request" ? { outcome: "rejected" } : { cancelled: true };
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }) + "\n");
    return;
  }
  if (msg.id !== undefined) {
    const p = pending.get(msg.id);
    pending.delete(msg.id);
    if (p) (msg.error ? p.rej(new Error(JSON.stringify(msg.error))) : p.res(msg.result));
    return;
  }
  if (msg.method === "session.status") {
    const st = msg.params?.status;
    if (st === "running") running = true;
    if (st === "idle") idle = true;
    return;
  }
  if (msg.method === "session.event") {
    const ev = msg.params?.event ?? {};
    eventTypes.set(ev.type, (eventTypes.get(ev.type) ?? 0) + 1);
    // Take the assistant text strictly from message.content blocks of type "text".
    // A generic recursive scan over the whole event double-counts (the same text
    // appears under message.content and again in a sibling field) -- observed
    // 2026-11-17 as a 2x-duplicated artifact.
    if (ev.type === "assistant/message") {
      const blocks = ev.data?.message?.content;
      const parts = [];
      if (Array.isArray(blocks)) {
        for (const b of blocks) if (b?.type === "text" && typeof b.text === "string") parts.push(b.text);
      } else if (typeof ev.data?.text === "string") {
        parts.push(ev.data.text);
      }
      const joined = parts.join("").trim();
      if (joined) assistantText.push(joined);
    }
  }
});

const run = async () => {
  const init = await send("initialize", { cwd: runtimeDir, provider: PROVIDER, model: MODEL, approvalRequests: true });
  say(`PASS initialize: ${JSON.stringify(init?.serverInfo)}`);

  const specMode = task.output_spec?.deliver === "chart-spec" || task.output_spec?.kind === "chart-spec";
  // sha256 of the exact bytes the worker is about to be shown; the spec has to
  // echo it so a stale/recycled spec can never be rendered against new data.
  const inputSha =
    task.input_ref?.sha256 ??
    (task.input_ref && existsSync(task.input_ref.path) ? sha256(readFileSync(task.input_ref.path)) : "");

  const instruction = specMode
    ? [
        "你是 P4 worker。任务类型 = chart（图表），交付形态 = chart-spec（中间件）。",
        "只输出一个 JSON 对象，不要解释、不要 Markdown 代码围栏、不要任何前后缀文字。",
        "契约字段：spec_version / kind / title / x{column,label,scale} / y{column,label,scale} / series{column,include[],labels{}} / style{width_in,height_in,dpi,grid} / source{input,input_sha256}。",
        "kind 取 line|bar|scatter；x.scale 与 y.scale 取 linear|log。",
        "注意两个 namespace 别混：委任书里 output_spec.deliver=chart-spec 说的是「交付形态」，而 spec 自己的 kind 只能是 line|bar|scatter —— 不要把 chart-spec 写进 spec.kind。",
        "【硬约束】**不许把任何数值写进 spec** —— 不得出现 data / values / points 之类的键，不得出现数值数组。",
        "数值由 P1 从 CSV 现读并渲染；你只负责「哪一列当 x、哪几列当 series、轴怎么叫、要不要对数轴」。",
        `source.input_sha256 必须原样填这一段：${inputSha}`,
        `工具面（authority.tools，已钉死）：${officialTools.join(", ") || "(none)"}。只允许用这些工具；输入已在下方给出，不必读文件。`,
        "",
        "=== 委任书 ===",
        JSON.stringify(redactDelegation(delegation), null, 2),
        "",
        "=== 输入内容（最小化：统计摘要 + 降采样，非原始行）===",
        promptText,
      ].join("\n")
    : [
        "你是 P4 worker。下面是一份委任书（JSON）与要处理的输入内容。",
        "按 output_spec 产出产物正文，只输出产物本身，不要解释、不要 Markdown 代码围栏。",
        "若 task_type=chart，产出一个合法 JSON 对象（键自定，须反映输入中的数值）。",
        `工具面（authority.tools，已钉死）：${officialTools.join(", ") || "(none)"}。只允许用这些工具；输入已在下方给出，不必读文件。`,
        "",
        "=== 委任书 ===",
        JSON.stringify(redactDelegation(delegation), null, 2),
        "",
        "=== 输入内容（最小化后）===",
        promptText,
      ].join("\n");

  const promptRes = await send("session/prompt", {
    sessionId,
    contentBlocks: [{ type: "text", text: instruction }],
  });
  say(`PASS session/prompt: ${JSON.stringify(promptRes)}`);

  const deadline = Date.now() + waitSec * 1000;
  while (Date.now() < deadline) {
    if (idle) break;
    await new Promise((r) => setTimeout(r, 250));
  }
  if (!idle) die(3, `FAIL runtime: session never reached idle within ${waitSec}s`);

  const content = assistantText.at(-1) ?? "";
  if (content.length === 0) die(3, `FAIL runtime: no assistant text captured (events: ${JSON.stringify([...eventTypes])})`);

  // ------------------------------------------------------------ deliverables
  // Two artifact paths:
  //   default           : the model's text IS the artifact (W2-1 behaviour)
  //   kind=chart-spec   : the model emits a chart-spec, P1 renders png+svg+csv
  //                       Numbers never travel through the spec.
  const naming = task.output_spec.naming ?? `result.${taskId}.txt`;
  const fileName = naming.replace(/\$\{task_id\}/g, taskId);
  const outPath = join(targetDir, fileName);
  mkdirSync(targetDir, { recursive: true });

  let outputs;
  let primaryPath;

  if (specMode) {
    const specPath = join(runtimeDir, "receipts", `${taskId}.spec.json`);
    const jsonText = content.replace(/^\s*```(?:json)?\s*/i, "").replace(/\s*```\s*$/, "").trim();
    let spec;
    try {
      spec = JSON.parse(jsonText);
    } catch (err) {
      die(3, `FAIL spec: unparseable JSON from worker (${err.message}) :: ${jsonText.slice(0, 200)}`);
    }

    const csvBuf = inputText.length > 0 ? Buffer.from(inputText, "utf8") : Buffer.alloc(0);
    const lines = inputText.trimEnd().split(/\r?\n/);
    const header = lines[0] ? lines[0].split(",") : [];
    const rows = lines.slice(1).filter(Boolean).map((l) => l.split(","));
    // Recompute the sha of the bytes as shown, so a spec that echoes an older
    // input cannot slip through even if input_ref.sha256 was omitted.
    const shownSha = inputText.length > 0 ? sha256(csvBuf) : "";
    const specErrs = validateChartSpec(spec, { header, rows, inputSha: shownSha || inputSha });
    // The prompt carried no absolute path, so whatever the model echoed
    // into source.input is a logical name. Restore the real path locally — it
    // never leaves this machine, and it keeps the audit field truthful.
    if (spec !== null && typeof spec === "object" && spec.source !== undefined && task.input_ref !== undefined) {
      spec.source.input = task.input_ref.path;
    }
    // S4：使用者手填的标题优先于模型自拟。本地覆盖，绝不进 prompt ——
    // 所以它既不扩大外发面，也不给模型多一个变量。
    if (
      spec !== null &&
      typeof spec === "object" &&
      typeof task.title_override === "string" &&
      task.title_override.trim() !== ""
    ) {
      spec.title = task.title_override.trim();
    }
    writeJson(specPath, spec);
    if (specErrs.length > 0) {
      die(3, `FAIL spec: ${specErrs.length} contract violation(s)\n  - ${specErrs.join("\n  - ")}\n  spec: ${specPath}`);
    }
    say(`PASS spec: contract ok -> ${specPath}`);

    const py = process.env.PPA_PYTHON ?? process.env.PYTHON ?? "python";
    const renderArgs = [
      "--spec", specPath,
      "--csv", task.input_ref.path,
      "--out-dir", targetDir,
      "--stem", fileName,
    ];
    // Installed layout ships a PyInstaller build (no system Python needed): point
    // PPA_RENDER_EXE at it. Dev checkout keeps calling the .py through `python`.
    const rendererExe = process.env.PPA_RENDER_EXE;
    const render = rendererExe && existsSync(rendererExe)
      ? spawnSync(rendererExe, renderArgs, { cwd: runtimeDir, encoding: "utf8" })
      : spawnSync(py, [join(runtimeDir, "tools", "render-chart.py"), ...renderArgs], {
          cwd: runtimeDir,
          encoding: "utf8",
        });
    for (const line of `${render.stdout ?? ""}${render.stderr ?? ""}`.split(/\r?\n/)) {
      if (line.trim()) { say(`  render| ${line}`); runlog.write(JSON.stringify({ stream: "render", line }) + "\n"); }
    }
    if (render.status !== 0) die(3, `FAIL render: exit ${render.status}`);

    // Three deliverables: png + svg from the renderer, csv copied from the input
    // so the receiver gets data and picture together.
    const pngPath = join(targetDir, `${fileName}.png`);
    const svgPath = join(targetDir, `${fileName}.svg`);
    const csvOut = join(targetDir, `${fileName}.csv`);
    copyFileSync(task.input_ref.path, csvOut);
    outputs = [pngPath, svgPath, csvOut].map(toOutRef);
    primaryPath = svgPath;
  } else {
    writeFileSync(outPath, content.endsWith("\n") ? content : content + "\n", "utf8");
    outputs = [toOutRef(outPath)];
    primaryPath = outPath;
  }

  // receipt-side verification
  for (const o of outputs) {
    const p = o.locator.replace(/^file:\/\/\//, "");
    if (!inside(p, targetDir)) die(3, `FAIL receipt: locator ${p} escapes target_dir ${targetDir}`);
    if (o.bytes === 0) die(3, `FAIL receipt: artifact is empty: ${p}`);
  }
  // primary artifact = the one whose path equals primaryPath (compare by file URL:
  // locators are forward-slash, primaryPath is native, so a raw string compare
  // silently falls back to outputs[0] -- which is exactly what picks the PNG over
  // the SVG the contract names as primary).
  const primaryUrl = `file:///${primaryPath.replace(/\\/g, "/")}`;
  const primary = outputs.find((o) => o.locator === primaryUrl) ?? outputs[0];

  const receipt = {
    task_id: taskId,
    ok: true,
    dispatched: true,
    session_id: sessionId,
    message_id: promptRes?.messageId,
    output_ref: {
      locator: primary.locator,
      bytes: primary.bytes,
      sha256: primary.sha256,
    },
    // Additive: the full deliverable set. `output_ref` still points at
    // the primary artifact, so every existing ruler assertion keeps its meaning.
    outputs,
    acceptance_ref: task.acceptance_ref,
    authority_tools: officialTools,
    event_types: Object.fromEntries(eventTypes),
    checked_at: new Date().toISOString(),
  };
  writeJson(receiptPath, receipt);
  say(`PASS receipt: ${receiptPath} artifacts=${outputs.length} primary=${primary.bytes}B sha256=${primary.sha256.slice(0, 12)}…`);
  say(`PASS e2e: task file -> delegation -> session -> ${specMode ? "chart-spec -> render(png/svg/csv)" : "artifact"} -> receipt`);

  await send("shutdown", {}).catch(() => {});
  runlog.end();
  child.stdin.end();
  return 0;
};

run()
  .then((code) => setTimeout(() => process.exit(code ?? 0), 300))
  .catch((err) => {
    runlog.end();
    die(3, `FAIL runtime: ${err.message}`);
  });
