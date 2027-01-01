// Launcher logic (W2-3 v0). Kept in Node instead of batch because cmd's
// `for /f` breaks on a quoted executable path -- 2026-11-19 实测:
//   for /f ... in (`"C:\...\node.exe" "script"`)  ->  文件名、目录名或卷标语法不正确
// so the batch shim stays two lines and all the real work happens here.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";
import { createHash } from "node:crypto";
import { createInterface } from "node:readline";

const here = dirname(fileURLToPath(import.meta.url));
const app = join(here, "..");
const nodeExe = process.execPath;
const base = process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local");
const cfgDir = join(base, "PPA");
const cfgPath = join(cfgDir, "config.json");
const outDir = join(app, "tasks", "out");
const sampleTask = join(app, "tasks", "inbox", "T9-chart-spec.json");

// `--set-key` forces the wizard; `--selfcheck-only` is what automation calls;
// `--menu` forces the interactive menu even on piped stdin (testing hook).
const forceKey = process.argv.includes("--set-key");
const selfcheckOnly = process.argv.includes("--selfcheck-only");
const forceMenu = process.argv.includes("--menu");

const line = (s = "") => process.stdout.write(`${s}\n`);

const readKey = () => {
  try {
    return String(JSON.parse(readFileSync(cfgPath, "utf8")).api_key ?? "");
  } catch {
    return "";
  }
};

/** 整份 config（key + prefs），读不到给空对象。 */
const readConfig = () => {
  try {
    const c = JSON.parse(readFileSync(cfgPath, "utf8"));
    return c && typeof c === "object" ? c : {};
  } catch {
    return {};
  }
};

/** 使用者偏好（S4 参数面板落盘的地方）。 */
const readPrefs = () => {
  const c = readConfig();
  return c.prefs && typeof c.prefs === "object" ? c.prefs : {};
};

const ask = (q) =>
  new Promise((res) => {
    // Piped input can already be exhausted (EOF) before the prompt is shown; in
    // that case readline never fires question() and Node reports an unsettled
    // top-level await. Settle immediately instead.
    if (process.stdin.readableEnded || process.stdin.destroyed) {
      res("");
      return;
    }
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    let done = false;
    const finish = (v) => {
      if (done) return;
      done = true;
      try {
        rl.close();
      } catch {
        /* already closed */
      }
      res(v);
    };
    rl.on("close", () => finish(""));
    process.stdin.once("end", () => finish(""));
    rl.question(q, (a) => finish(a.trim()));
  });

const header = () => {
  line("");
  line("==================================================");
  line("   dsh-mandate · v0");
  line("==================================================");
};

// 1) Key wizard when there is no config, the key is empty, or --set-key was given.
const wizard = () => {
  const r = spawnSync(nodeExe, [join(here, "setup-key.mjs")], { stdio: "inherit" });
  return r.status === 0;
};

/** Pre-dispatch validation: no session, no tokens. */
const selfcheck = () => {
  const env = { ...process.env };
  const key = readKey();
  if (key) env.DEEPSEEK_API_KEY = key;
  const rendererExe = join(app, "tools", "pyrender", "render-chart", "render-chart.exe");
  if (existsSync(rendererExe)) env.PPA_RENDER_EXE = rendererExe;
  line("");
  line("--- 自检（不联网、不花 token）---");
  const r = spawnSync(
    nodeExe,
    [join(app, "p1", "dispatch.mjs"), "--task", sampleTask, "--task-id", "selfcheck", "--dry-run"],
    { cwd: app, env, stdio: "inherit" },
  );
  if (r.status === 0) {
    line("--- 自检通过 ---");
    return true;
  }
  line("--- 自检失败，见上面几行 ---");
  return false;
};

/** The real thing: one chart task, costs a few tokens. */
const runSample = () => {
  const key = readKey();
  if (!key) {
    line("");
    line("还没有 API Key，无法运行真实任务。请先选 [2] 填写。");
    return false;
  }
  const env = { ...process.env, DEEPSEEK_API_KEY: key };
  const rendererExe = join(app, "tools", "pyrender", "render-chart", "render-chart.exe");
  if (existsSync(rendererExe)) env.PPA_RENDER_EXE = rendererExe;
  const taskId = `run-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "")}`;
  line("");
  line(`--- 运行示例任务（会消耗少量 API token），task-id=${taskId} ---`);
  const r = spawnSync(
    nodeExe,
    [join(app, "p1", "dispatch.mjs"), "--task", sampleTask, "--task-id", taskId, "--wait", "180"],
    { cwd: app, env, stdio: "inherit" },
  );
  if (r.status !== 0) {
    line("--- 运行失败，见上面几行；日志在 receipts\\ ---");
    return false;
  }
  line("");
  line("--- 运行成功，产物在这里 ---");
  line(`  PNG: ${join(outDir, `lr-decay-loss.chart.${taskId}.png`)}`);
  line(`  SVG: ${join(outDir, `lr-decay-loss.chart.${taskId}.svg`)}`);
  line(`  CSV: ${join(outDir, `lr-decay-loss.chart.${taskId}.csv`)}`);
  return true;
};

const openOutDir = () => {
  spawnSync("explorer.exe", [outDir], { stdio: "ignore" });
};

// ------------------------------------------------------------ CLI subcommands
// S2 (2026-11-20): the workbench drives this file over stdio instead of a TTY.
// Contract: exactly ONE line of JSON on stdout per invocation; anything a human
// might want to read goes to stderr. The interactive menu below is untouched, so
// a double-click without arguments still behaves exactly as before.
const SUBCOMMANDS = new Set(["list-tasks", "read-config", "write-config", "save-prefs", "run", "selfcheck"]);
const sub = process.argv[2];

if (SUBCOMMANDS.has(sub)) {
  const argOf = (name, fallback) => {
    const i = process.argv.indexOf(name);
    return i >= 0 && process.argv[i + 1] !== undefined ? process.argv[i + 1] : fallback;
  };
  const log = (s) => process.stderr.write(`${s}\n`);
  const emit = (obj) => process.stdout.write(`${JSON.stringify(obj)}\n`);
  const sha256File = (p) => createHash("sha256").update(readFileSync(p)).digest("hex");

  if (sub === "list-tasks") {
    const dir = join(app, "tasks", "inbox");
    const tasks = [];
    if (existsSync(dir)) {
      for (const name of readdirSync(dir).sort()) {
        if (!name.endsWith(".json")) continue;
        try {
          const t = JSON.parse(readFileSync(join(dir, name), "utf8"));
          tasks.push({
            id: t.task_id ?? name.replace(/\.json$/, ""),
            file: name,
            task_type: t.task_type ?? null,
            deliver: t.deliver ?? null,
            input: typeof t.input === "string" ? t.input.replace(/^.*[\\/]/, "") : null,
          });
        } catch (err) {
          log(`WARN unreadable task file ${name}: ${err.message}`);
        }
      }
    }
    emit({ ok: true, count: tasks.length, tasks });
    process.exit(0);
  }

  if (sub === "read-config") {
    const key = readKey();
    emit({
      ok: true,
      path: cfgPath,
      configured: key.trim() !== "",
      key_hint: key ? `${key.slice(0, 4)}...${key.slice(-4)}` : null,
      out_dir: outDir,
      prefs: readPrefs(),
      inputs: (() => {
        const d = join(app, "tasks", "in");
        if (!existsSync(d)) return [];
        return readdirSync(d).filter((f) => /\.(csv|json)$/i.test(f)).sort();
      })(),
    });
    process.exit(0);
  }

  if (sub === "write-config") {
    const key = (argOf("--key", "") || "").trim();
    if (!/^sk-[A-Za-z0-9_-]{18,}$/.test(key)) {
      emit({ ok: false, error: "invalid_key", detail: "key must start with sk- and be >= 20 chars" });
      process.exit(2);
    }
    mkdirSync(cfgDir, { recursive: true });
    // 合并写入：不能把 prefs 冲掉（S4 参数面板与 key 共用同一份 config）
    writeFileSync(cfgPath, `${JSON.stringify({ ...readConfig(), api_key: key }, null, 2)}\n`, "utf8");
    spawnSync("icacls", [cfgPath, "/inheritance:r", "/grant:r", `${process.env.USERNAME}:(F)`], { stdio: "ignore" });
    emit({ ok: true, path: cfgPath });
    process.exit(0);
  }

  if (sub === "save-prefs") {
    if (!existsSync(cfgDir)) mkdirSync(cfgDir, { recursive: true });
    const prefs = { ...readPrefs() };
    const setNum = (flag, key) => {
      const v = argOf(flag, null);
      if (v === null) return;
      const n = Number(v);
      if (Number.isFinite(n) && n >= 0) prefs[key] = n;
    };
    // 键名必须与 run 里读的一致：minimize_points / maxBytes
    setNum("--points", "minimize_points");
    setNum("--max-bytes", "maxBytes");
    const setStr = (flag, key) => {
      const v = argOf(flag, null);
      if (v !== null) prefs[key] = String(v);
    };
    setStr("--title", "title_override");
    setStr("--input", "input_file");
    setStr("--out-dir", "out_dir");
    const cur = readConfig();
    writeFileSync(cfgPath, `${JSON.stringify({ ...cur, prefs }, null, 2)}\n`, "utf8");
    spawnSync("icacls", [cfgPath, "/inheritance:r", "/grant:r", `${process.env.USERNAME}:(F)`], { stdio: "ignore" });
    emit({ ok: true, prefs });
    process.exit(0);
  }

  if (sub === "selfcheck") {
    const env = { ...process.env };
    const key = readKey();
    if (key) env.DEEPSEEK_API_KEY = key;
    const rendererExe = join(app, "tools", "pyrender", "render-chart", "render-chart.exe");
    if (existsSync(rendererExe)) env.PPA_RENDER_EXE = rendererExe;
    const r = spawnSync(
      nodeExe,
      [join(app, "p1", "dispatch.mjs"), "--task", sampleTask, "--task-id", "selfcheck", "--dry-run"],
      { cwd: app, env, encoding: "utf8" },
    );
    log(r.stdout ?? "");
    log(r.stderr ?? "");
    emit({ ok: r.status === 0, exit_code: r.status });
    process.exit(r.status === 0 ? 0 : 1);
  }

  if (sub === "run") {
    const taskArg = argOf("--task", "T9-chart-spec");
    const key = readKey();
    if (!key) {
      emit({ ok: false, error: "no_api_key", detail: "run 'write-config --key sk-...' first" });
      process.exit(2);
    }
    const looksLikePath = taskArg.includes("/") || taskArg.includes("\\");
    const taskPath = looksLikePath
      ? taskArg
      : join(app, "tasks", "inbox", taskArg.endsWith(".json") ? taskArg : `${taskArg}.json`);
    if (!existsSync(taskPath)) {
      emit({ ok: false, error: "task_not_found", detail: taskPath });
      process.exit(2);
    }
    const taskId = `run-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "")}`;
    const env = { ...process.env, DEEPSEEK_API_KEY: key };
    const rendererExe = join(app, "tools", "pyrender", "render-chart", "render-chart.exe");
    if (existsSync(rendererExe)) env.PPA_RENDER_EXE = rendererExe;

    // S4 参数面板：使用者偏好在这里注入 task。**只在 Node 侧合并** ——
    // 前端永远不拼 task 文件，也就没法绕过 minimize 策略。
    const prefs = readPrefs();
    let effectiveTask = taskPath;
    if (Object.keys(prefs).length > 0) {
      const merged = JSON.parse(readFileSync(taskPath, "utf8"));
      if (Number.isFinite(prefs.minimize_points)) {
        merged.minimize = { ...(merged.minimize || {}), points: prefs.minimize_points };
      }
      if (Number.isFinite(prefs.maxBytes)) {
        merged.minimize = { ...(merged.minimize || {}), max_bytes: prefs.maxBytes };
      }
      if (typeof prefs.title_override === "string" && prefs.title_override.trim() !== "") {
        merged.title_override = prefs.title_override.trim();
      }
      if (typeof prefs.input_file === "string" && prefs.input_file.trim() !== "") {
        merged.input = join(app, "tasks", "in", prefs.input_file.trim());
      }
      if (typeof prefs.out_dir === "string" && prefs.out_dir.trim() !== "") {
        merged.out_dir = prefs.out_dir.trim();
      }
      const tmpDir = join(app, "tasks", "tmp");
      mkdirSync(tmpDir, { recursive: true });
      effectiveTask = join(tmpDir, `${taskId}.json`);
      writeFileSync(effectiveTask, `${JSON.stringify(merged, null, 2)}\n`, "utf8");
      log(`prefs applied: ${JSON.stringify(merged.minimize ?? {})} title=${JSON.stringify(merged.title_override ?? null)}`);
    }

    const t0 = Date.now();
    const r = spawnSync(
      nodeExe,
      [
        join(app, "p1", "dispatch.mjs"),
        "--task", effectiveTask,
        "--task-id", taskId,
        "--wait", argOf("--wait", "180"),
      ],
      { cwd: app, env, encoding: "utf8" },
    );
    log(r.stdout ?? "");
    log(r.stderr ?? "");
    const artifacts = [];
    if (existsSync(outDir)) {
      for (const name of readdirSync(outDir).sort()) {
        if (!name.includes(taskId)) continue;
        const p = join(outDir, name);
        artifacts.push({ name, path: p, bytes: statSync(p).size, sha256: sha256File(p) });
      }
    }
    emit({
      ok: r.status === 0,
      task_id: taskId,
      task_file: basename(taskPath),
      exit_code: r.status,
      elapsed_ms: Date.now() - t0,
      artifacts,
    });
    process.exit(r.status === 0 ? 0 : r.status || 1);
  }
}

// ------------------------------------------------------------------ machine path
// Non-interactive (piped / automation / CI): exactly the old behaviour, so the
// self-check contract used by W2-3 acceptance keeps working unchanged.
if ((!process.stdin.isTTY && !forceMenu) || selfcheckOnly) {
  header();
  if (selfcheckOnly) {
    const ok = selfcheck();
    process.exit(ok ? 0 : 1);
  }
  if (forceKey || !existsSync(cfgPath) || readKey().trim() === "") {
    if (existsSync(cfgPath) && readKey().trim() === "" && !forceKey) {
      line("上次没有填 API key（空 key 也能用，但只能跑不联网的自检）。");
      line("现在补一次；直接回车 = 继续跳过。");
    }
    if (!wizard()) {
      line("FAIL first-run setup aborted.");
      process.exit(1);
    }
  }
  const key = readKey();
  line(key ? `[ok] API Key 已读取（${cfgPath}）` : "[--] 没有 API Key —— 只跑离线自检");
  const ok = selfcheck();
  line("");
  line(`数据目录: ${cfgDir}`);
  line(`程序目录: ${app}`);
  process.exit(ok ? 0 : 1);
}

// ------------------------------------------------------------------ human path
// Double-click from the desktop shortcut: a plain menu, because a novice will not
// type commands (user request, 2026-11-19).
header();
if (forceKey) wizard();

for (;;) {
  const key = readKey();
  line("");
  line(key ? `API Key: 已配置` : `API Key: 未配置（只能自检）`);
  line("");
  line("  [1] 跑一次示例任务，出一张图（PNG + SVG + CSV）");
  line("  [2] 填写 / 更换 API Key");
  line("  [3] 只做自检（不联网、不花 token）");
  line("  [4] 打开产物文件夹");
  line("  [0] 退出");
  line("");
  const choice = (await ask("请输入序号后回车: ")).replace(/^\[|\]$/g, "");
  if (choice === "0" || choice === "") {
    line("已退出。");
    process.exit(0);
  }
  if (choice === "1") {
    runSample();
    await ask("按回车返回菜单...");
  } else if (choice === "2") {
    wizard();
    await ask("按回车返回菜单...");
  } else if (choice === "3") {
    selfcheck();
    await ask("按回车返回菜单...");
  } else if (choice === "4") {
    openOutDir();
  } else {
    line("没有这个序号，请输入 0-4。");
  }
}
