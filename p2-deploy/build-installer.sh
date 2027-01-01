#!/usr/bin/env bash
# Build the P2 installer v0 (W2-3).
#
#   ./build-installer.sh
#
# Stage layout (all relative to the installed {app} dir, so the launcher works
# identically from a repo checkout and from the installed copy):
#   node.exe  p1\  tools\  tasks\  cordis.yml  p1-host.mjs  package.json
#   node_modules\           <- vendored: target machine needs no Node/npm/network
#   launcher\               <- ppa-launch.cmd + setup-key.mjs + read-key.mjs
#   tools\pyrender\render-chart\   <- PyInstaller output: no system Python needed
#
# Env overrides:
#   PYRENDER_DIR  PyInstaller onedir output (contains render-chart.exe)
#   NODE_EXE      node.exe to vendor          (default: C:/Program Files/nodejs/node.exe)
#   ISCC          Inno Setup compiler         (default: iscc)
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
RUNTIME="$ROOT/p1-skeleton/runtime"
DEPLOY="$ROOT/p2-deploy"
STAGE="$DEPLOY/stage"

PYRENDER_DIR="${PYRENDER_DIR:-./dist/render-chart}"
NODE_EXE="${NODE_EXE:-C:/Program Files/nodejs/node.exe}"
ISCC="${ISCC:-iscc}"

need() { [ -e "$1" ] || { echo "FAIL missing: $1" >&2; exit 2; }; }
need "$RUNTIME/p1/dispatch.mjs"
need "$NODE_EXE"
need "$ISCC"
need "$PYRENDER_DIR/render-chart.exe"

echo "== staging -> $STAGE"
rm -rf "$STAGE"
mkdir -p "$STAGE/tools/pyrender" "$STAGE/launcher"

# 1) runtime tree, minus run data (receipts / rendered artifacts are produced on
#    the target machine, never shipped).
cp -r "$RUNTIME/." "$STAGE/"
rm -rf "$STAGE/tasks/out" "$STAGE/receipts"
mkdir -p "$STAGE/tasks/out" "$STAGE/receipts"

# 2) vendored node runtime
cp "$NODE_EXE" "$STAGE/node.exe"

# 3) launcher + first-run wizard
cp "$DEPLOY/launcher/ppa-launch.cmd" "$STAGE/ppa-launch.cmd"
cp "$DEPLOY/launcher/ppa-run.mjs" "$DEPLOY/launcher/setup-key.mjs" "$STAGE/launcher/"

# 4) Python side as a standalone exe tree
cp -r "$PYRENDER_DIR/." "$STAGE/tools/pyrender/render-chart/"

du -sh "$STAGE" | awk '{print "== stage size: " $1}'

echo "== compiling installer"
# ISCC is a native exe: it does not understand MSYS paths ("/c/..." is parsed as
# an option), so the .iss path must be handed over in Windows form.
"$ISCC" "$(cygpath -w "$DEPLOY/installer/ppa.iss")"
ls -l "$DEPLOY/dist"/*.exe | awk '{print "== installer: " $9 " (" $5 " bytes)"}'
