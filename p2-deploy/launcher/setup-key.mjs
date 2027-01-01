// First-run API key wizard (W2-3 v0).
// Writes %LOCALAPPDATA%\PPA\config.json with the key, then locks the file down to
// the current user only. The key never touches the registry, the repo, or argv.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { homedir, userInfo } from "node:os";

const base = process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local");
const cfgDir = join(base, "PPA");
const cfgPath = join(cfgDir, "config.json");

function askMasked(prompt) {
  return new Promise((resolve) => {
    const stdin = process.stdin;
    // Non-TTY (piped input, CI, automated install check): raw mode is unavailable,
    // so read one line plainly and say so instead of throwing.
    if (!stdin.isTTY || !stdin.setRawMode) {
      console.log(`${prompt}(non-interactive stdin: input will be echoed)`);
      let buf = "";
      stdin.setEncoding("utf8");
      stdin.on("data", (chunk) => {
        const nl = chunk.indexOf("\n");
        buf += nl >= 0 ? chunk.slice(0, nl) : chunk;
        if (nl >= 0) { stdin.removeAllListeners("data"); stdin.pause(); resolve(buf.replace(/\r$/, "")); }
      });
      stdin.on("end", () => resolve(buf.replace(/\r$/, "")));
      stdin.resume();
      return;
    }
    process.stdout.write(prompt);
    const wasRaw = Boolean(stdin.isRaw);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    let buf = "";
    const onData = (chunk) => {
      for (const c of chunk) {
        if (c === "\r" || c === "\n") {
          stdin.setRawMode(wasRaw);
          stdin.pause();
          stdin.removeListener("data", onData);
          process.stdout.write("\n");
          resolve(buf);
          return;
        }
        if (c === "\u0003") { process.stdout.write("\n"); process.exit(1); }
        if (c === "\u0008" || c === "\u007f") {
          if (buf.length > 0) { buf = buf.slice(0, -1); process.stdout.write("\b \b"); }
          continue;
        }
        buf += c;
        process.stdout.write("*");
      }
    };
    stdin.on("data", onData);
  });
}

const main = async () => {
  console.log("==============================================");
  console.log(" dsh-mandate · 首次运行配置");
  console.log("==============================================");
  console.log("需要一次 DeepSeek API Key（只在本机保存，不进注册表、不进仓库）。");
  console.log("留空直接回车 = 跳过（之后仍可只跑不联网的自检）。\n");

  // Never destroy a working key with an accidental empty Enter: an empty input
  // keeps whatever is already stored (2026-11-19 — a stray Enter wiped a key that
  // had just been entered, and the next request died with a 401).
  let prevKey = "";
  if (existsSync(cfgPath)) {
    try {
      prevKey = String(JSON.parse(readFileSync(cfgPath, "utf8")).api_key ?? "");
    } catch {
      prevKey = "";
    }
  }

  const KEY_RE = /^sk-[A-Za-z0-9_-]{16,}$/;
  let key = "";
  for (let attempt = 1; attempt <= 3; attempt++) {
    const typed = (await askMasked("API Key（输入不回显）: ")).trim();
    if (typed === "" && prevKey !== "") {
      console.log("\n输入为空 —— 保留原有 key（未改动）。");
      return 0;
    }
    if (typed === "") {
      key = "";
      break;
    }
    if (!KEY_RE.test(typed)) {
      // Real case 2026-11-19: the console got "%LOCALAPPDATA%\PPA\app"
      // (a pasted/dragged path) and happily stored it as the key -> every request
      // 401'd. Never save something that cannot be a DeepSeek key.
      console.log(
        `\n这不像 API Key（应为 sk- 开头、共 20 位以上）。你输入的是 ${typed.length} 个字符，开头是「${typed.slice(0, 6)}」。`,
      );
      if (attempt < 3) {
        console.log("请重输（第 " + attempt + "/3 次）；直接回车 = 跳过。");
        console.log("提示：在 DeepSeek 控制台复制以 sk- 开头的整串，右键粘贴到本窗口。");
        continue;
      }
      console.log("\n三次都不像 key —— 本次不保存，保留原配置。");
      return 1;
    }
    key = typed;
    break;
  }

  mkdirSync(cfgDir, { recursive: true });
  writeFileSync(
    cfgPath,
    JSON.stringify(
      {
        provider: "deepseek",
        model: "deepseek-flash",
        api_key: key,
        created_at: new Date().toISOString(),
      },
      null,
      2,
    ) + "\n",
    "utf8",
  );

  // Lock the file to the current user only (drop inherited ACEs).
  try {
    const who = `${process.env.USERDOMAIN ?? userInfo().username}\\${process.env.USERNAME ?? userInfo().username}`;
    execFileSync("icacls", [cfgPath, "/inheritance:r", "/grant:r", `${who}:F`], { stdio: "ignore" });
    console.log(`PASS 配置已写入并锁定：${cfgPath}`);
  } catch {
    console.log(`WARN 配置已写入，但 ACL 收紧失败：${cfgPath}`);
  }
  return 0;
};

main().then((c) => process.exit(c ?? 0));
