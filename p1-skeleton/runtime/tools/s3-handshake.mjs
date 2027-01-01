#!/usr/bin/env node
/**
 * S3 handshake probe: drives ./p1-host.mjs over the DSH SDK JSON-RPC wire
 * (newline-delimited JSON-RPC 2.0, see @deepseek-ai/dsh-sdk-protocol).
 *
 * Usage:
 *   node tools/s3-handshake.mjs                     # initialize only
 *   node tools/s3-handshake.mjs --prompt "say OK"   # initialize + one session/prompt
 *   node tools/s3-handshake.mjs --prompt "..." --allow-approvals --wait 90
 *
 * Exit: 0 on a successful handshake (and, with --prompt, on {messageId} + one
 * session.event), 1 otherwise. Every wire frame is echoed to stderr with a tag so
 * stdout stays clean for machine assertions.
 */
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const runtimeDir = join(here, "..");

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(name);
const opt = (name, fallback) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : fallback;
};

const prompt = opt("--prompt", undefined);
const waitMs = Number(opt("--wait", "60")) * 1000;
const allowApprovals = flag("--allow-approvals");
const provider = opt("--provider", "deepseek-official");
const model = opt("--model", "deepseek-flash");
const sessionId = opt("--session", `s3-${Date.now()}`);

const log = (tag, obj) => process.stderr.write(`[${tag}] ${JSON.stringify(obj)}\n`);

const child = spawn(process.execPath, [join(runtimeDir, "p1-host.mjs"), "cordis.yml"], {
  cwd: runtimeDir,
  env: process.env,
  stdio: ["pipe", "pipe", "pipe"],
});

child.stderr.on("data", (b) => process.stderr.write(`[host:stderr] ${b}`));

let nextId = 1;
const pending = new Map();
const send = (method, params) => {
  const id = nextId++;
  const frame = { jsonrpc: "2.0", id, method, params };
  child.stdin.write(JSON.stringify(frame) + "\n");
  return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
};

let sawEvent = 0;
let sawStatus = [];
let approvals = 0;
const rl = createInterface({ input: child.stdout });
rl.on("line", (line) => {
  if (!line.trim()) return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    log("bad-frame", line);
    return;
  }
  if (msg.id !== undefined && msg.method !== undefined) {
    // server -> client request (approval/request, user-question/ask)
    log("server-request", msg);
    let result;
    if (msg.method === "approval/request") {
      approvals += 1;
      result = { outcome: allowApprovals ? "allowed-once" : "rejected" };
      process.stderr.write(`APPROVAL-REQ #${approvals} tool=${msg.params?.toolName} outcome=${result.outcome}\n`);
    } else if (msg.method === "user-question/ask") {
      result = { cancelled: true };
    } else {
      result = {};
    }
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }) + "\n");
    return;
  }
  if (msg.id !== undefined) {
    const p = pending.get(msg.id);
    pending.delete(msg.id);
    log("response", msg);
    if (p) (msg.error ? p.reject(new Error(JSON.stringify(msg.error))) : p.resolve(msg.result));
    return;
  }
  if (msg.method === "session.event") sawEvent += 1;
  if (msg.method === "session.status") sawStatus.push(msg.params?.status ?? msg.params);
  log("notification", msg);
});

const fail = (stage, err) => {
  process.stderr.write(`FAIL ${stage}: ${err?.message ?? err}\n`);
  try {
    child.kill();
  } catch {}
  process.exit(1);
};

const main = async () => {
  const init = await send("initialize", {
    cwd: runtimeDir,
    provider,
    model,
    approvalRequests: true,
  });
  process.stderr.write(`PASS initialize: serverInfo=${JSON.stringify(init?.serverInfo)}\n`);

  if (prompt === undefined) {
    await send("shutdown", {}).catch(() => {});
    process.stderr.write(`PASS s3-handshake: initialize only (no prompt requested)\n`);
    child.stdin.end();
    return 0;
  }

  const res = await send("session/prompt", {
    sessionId,
    contentBlocks: [{ type: "text", text: prompt }],
  });
  process.stderr.write(`PASS session/prompt: ${JSON.stringify(res)}\n`);

  const deadline = Date.now() + waitMs;
  if (flag("--until-idle")) {
    // Wait for the whole turn, not just the first event: an approval/request can
    // arrive after the first session.event and would otherwise be cut off by
    // shutdown (observed 2026-11-17).
    while (Date.now() < deadline && !sawStatus.includes("idle")) {
      await new Promise((r) => setTimeout(r, 250));
    }
  } else {
    while (Date.now() < deadline && sawEvent === 0) {
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  process.stderr.write(`READING events=${sawEvent} approvals=${approvals} status=${JSON.stringify(sawStatus)}\n`);
  if (sawEvent === 0) fail("session-event", new Error("no session.event within wait window"));
  if (flag("--until-idle") && !sawStatus.includes("idle"))
    fail("idle", new Error(`session not idle within ${waitMs / 1000}s`));

  await send("shutdown", {}).catch(() => {});
  process.stderr.write(`PASS s3-handshake: initialize + prompt + ${sawEvent} session.event\n`);
  child.stdin.end();
  return 0;
};

main()
  .then((code) => setTimeout(() => process.exit(code ?? 0), 300))
  .catch((err) => fail("handshake", err));
