#!/usr/bin/env node
/**
 * PPA P1 host.
 *
 * Serves the DSH SDK JSON-RPC protocol on stdio (same wire as
 * `dsh-jsonrpc-agent`), but owns the launcher-provided context slots that
 * `@deepseek-ai/dsh-sdk-app` injects: `cmdlineArgs`, `appExit`, `appReady`.
 *
 * Why this file exists: the published `dsh-jsonrpc-agent` bin boots the external
 * config without those slots because the product CLI supplies them itself.
 * Booting the sdk-minimal tree straight through the published bin leaves
 * `dsh-sdk-app` pending on `service: cmdlineArgs` (observed 2026-11-17).
 * `@deepseek-ai/dsh-cmdline` is a library (`provideCmdline`), not a Cordis
 * plugin, so it cannot be added as a config entry either.
 *
 * `appReady` has no provider package either: it is a launcher slot with shape
 * `{ onReady(cb) -> cancel }` (see dsh-cmdline `exitOnStdinEnd`). We commit it
 * once boot() has mounted and activated the tree, so a stdin EOF that arrives
 * mid-boot still exits 0 after readiness instead of racing the mount.
 */
import { existsSync } from "node:fs";
import { boot, installFailLoud, loadEnv, resolveConfigPath } from "@deepseek-ai/dsh-app-boot";
import { provideCmdline } from "@deepseek-ai/dsh-cmdline";

const NAME = "ppa-p1-host";

installFailLoud(NAME);
loadEnv(NAME);

const requested = process.env.DSH_CORDIS_CONFIG ?? process.argv[2];
const configPath = requested ? resolveConfigPath(requested, undefined) : undefined;
if (configPath === undefined || !existsSync(configPath)) {
  process.stderr.write(
    `usage: ${NAME} <path/to/cordis.yml> (or set DSH_CORDIS_CONFIG=<path>); the config is required\n`,
  );
  process.exit(1);
}

function createAppReady() {
  let committed = false;
  const waiting = new Set();
  return {
    onReady(callback) {
      if (committed) {
        callback();
        return () => {};
      }
      waiting.add(callback);
      return () => {
        waiting.delete(callback);
      };
    },
    commit() {
      if (committed) return;
      committed = true;
      for (const callback of [...waiting]) {
        waiting.delete(callback);
        callback();
      }
    },
  };
}

const appReady = createAppReady();

/**
 * Authority pin (W2-S4b): map the 委任书 `authority.tools` list onto the agent's
 * tool face. `tools.restrict({ allow })` only works on a scoped context
 * (agent.ctx) -- a context-global restriction would mask every agent -- so it
 * has to happen on the `agent/created` event, once per session.
 *
 * The list arrives through PPA_AUTHORITY_TOOLS (comma separated, official tool
 * names). Empty/unset means "no restriction", which is only safe because the
 * dispatch side always sets it; p1/dispatch.mjs refuses to start a session
 * without an authority list.
 */
function pinAuthority(ctx) {
  const allow = (process.env.PPA_AUTHORITY_TOOLS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  ctx.on("agent/created", ({ agent }) => {
    const dump = (tag) => {
      try {
        const view = agent.ctx.tools.view(agent.ctx);
        const visible = view?.visible ? [...view.visible.keys()].sort() : [];
        const known = view?.restrictableNames ? [...view.restrictableNames].sort() : [];
        process.stderr.write(
          `[ppa:authority] ${tag} session=${agent.id} allow=${JSON.stringify(allow)} visible=${JSON.stringify(visible)} known=${JSON.stringify(known)}\n`,
        );
      } catch (err) {
        process.stderr.write(`[ppa:authority] ${tag} view FAILED: ${err?.message ?? err}\n`);
      }
    };
    // The pin itself happens at config level (PPA_TOOL_* flags -> tool
    // registration), so nothing is restricted here. `tools.restrict({allow})`
    // was tried at this exact point and produced no observable change on
    // 0.2.2-rc.3, so it is deliberately absent rather than silently ineffective.
    dump("t0");
    // The restriction lands through an effect layer; observe whether the derived
    // view picks it up synchronously or on the next tick.
    setTimeout(() => dump("t+200ms"), 200);
    setTimeout(() => dump("t+1000ms"), 1000);
  });
}

let exiting = false;
let rootCtx;

async function disposeAndExit(code) {
  if (exiting) return;
  exiting = true;
  try {
    await rootCtx?.fiber.dispose();
  } finally {
    process.exit(code);
  }
}

rootCtx = await boot(NAME, configPath, undefined, (ctx) => {
  provideCmdline(ctx, {
    args: process.argv.slice(3),
    exit: (code) => {
      void disposeAndExit(code ?? 0);
    },
    ready: appReady,
  });
  pinAuthority(ctx);
});

appReady.commit();

process.stdin.on("end", () => {
  void disposeAndExit(0);
});
process.on("SIGTERM", () => {
  void disposeAndExit(0);
});
process.on("SIGINT", () => {
  void disposeAndExit(130);
});
