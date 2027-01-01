#!/usr/bin/env bash
# fetch-refs.sh -- reproduce refs/deepseek-harness/ from MANIFEST-20261111.txt
#
# Why this exists:
#   refs/deepseek-harness/ is excluded from git by the parent repo's
#   .gitignore rule "**/refs/deepseek-harness/". Without this script a fresh
#   clone cannot rebuild the @deepseek-ai/dsh-* reference set that W1 needs.
#
# What it does:
#   Reads the manifest (columns: name@version <TAB> bytes <TAB> sha256),
#   checks every tarball already on disk, and downloads the missing ones from
#   the npm registry. Verification is byte + sha256 exact, so a partial or
#   corrupted mirror can never look "good enough".
#
# Usage:
#   bash scripts/fetch-refs.sh                 # verify, then fetch what is missing
#   bash scripts/fetch-refs.sh --verify-only   # verify only, no network
#   bash scripts/fetch-refs.sh --unpack        # also unpack tarballs into unpacked/
#   bash scripts/fetch-refs.sh --registry URL   # override registry (mirror)
#
# Exit codes:
#   0  every manifest entry present, size and sha256 match
#   1  one or more entries missing or mismatched after the run
#   2  environment problem (manifest missing, npm absent when fetch needed)
#
# Notes:
#   * Extra files in pkgs/ not listed in the manifest are warnings, not failures
#     (e.g. an older cordis version kept on purpose).
#   * Batch hashing: one sha256sum call for the whole directory, because per-file
#     process spawns cost ~180 ms each on MSYS (~70 s for 400 files).
#   * Requires: bash, awk, sed, sha256sum, stat. npm only when fetching.

set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REFS="$ROOT/refs/deepseek-harness"
PKGS="$REFS/pkgs"
UNPACKED="$REFS/unpacked"
MANIFEST="$REFS/MANIFEST-20261111.txt"

MODE="fetch"
DO_UNPACK=0
REGISTRY="${NPM_REGISTRY:-https://registry.npmjs.org}"

while [ $# -gt 0 ]; do
  case "$1" in
    --verify-only) MODE="verify" ;;
    --unpack)      DO_UNPACK=1 ;;
    --registry)    shift; REGISTRY="${1:-}" ;;
    -h|--help)     sed -n '2,34p' "${BASH_SOURCE[0]}"; exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
  shift
done

[ -f "$MANIFEST" ] || { echo "FATAL: manifest not found: $MANIFEST" >&2; exit 2; }
mkdir -p "$PKGS"

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

# ---- manifest -> normalized list: spec <TAB> bytes <TAB> sha256 ----
awk -F'\t' '!/^#/ && NF>=3 {printf "%s\t%s\t%s\n", $1, $2, $3}' "$MANIFEST" \
  | tr -d '\r' | sed 's/[[:space:]]*$//' > "$WORK/list.tsv"
total="$(wc -l < "$WORK/list.tsv" | tr -d ' ')"

# ---- spec -> tarball basename ----
tarball_name() {
  local spec="$1" version pkg base
  version="${spec##*@}"
  pkg="${spec%@*}"
  base="${pkg#@}"
  base="${base//\//-}"
  printf '%s-%s.tgz\n' "$base" "$version"
}

# ---- batch snapshot of what is on disk ----
# NOTE: never use shell globs on $PKGS here -- the repo path contains a literal
# "[builder]" directory name, which glob-square-brackets interpret as a
# character class, silently matching nothing. find is glob-free.
snapshot() {
  : > "$WORK/sha.txt"; : > "$WORK/size.txt"
  find "$PKGS" -maxdepth 1 -name '*.tgz' -print0 > "$WORK/tgz.list0" 2>/dev/null
  if [ -s "$WORK/tgz.list0" ]; then
    xargs -0 sha256sum < "$WORK/tgz.list0" > "$WORK/sha.txt" 2>/dev/null
    find "$PKGS" -maxdepth 1 -name '*.tgz' -printf '%f\t%s\n' > "$WORK/size.txt" 2>/dev/null
  fi
  # "hash *full/path with spaces" -> "basename <TAB> hash"
  awk '{h=$1; sub(/^[^ ]+ /,""); sub(/^\*/,""); n=$0; sub(/.*\//,"",n); print n"\t"h}' \
    "$WORK/sha.txt" > "$WORK/sha_map.tsv"
  awk -F'\t' '{print $1"\t"$2}' "$WORK/size.txt" > "$WORK/size_map.tsv"
}

lookup() {  # lookup <file> <map>  -> value or empty
  awk -F'\t' -v k="$1" '$1==k {print $2; exit}' "$2"
}

snapshot

fetch_pass=0
while [ "$fetch_pass" -lt 2 ]; do
  missing=()
  while IFS=$'\t' read -r spec bytes sha; do
    [ -n "$spec" ] || continue
    f="$(tarball_name "$spec")"
    if [ ! -f "$PKGS/$f" ]; then missing+=("$spec"); fi
  done < "$WORK/list.tsv"

  [ "${#missing[@]}" -eq 0 ] && break
  [ "$MODE" = "verify" ] && break
  command -v npm > /dev/null 2>&1 || {
    echo "FATAL: npm not found but ${#missing[@]} package(s) are missing" >&2; exit 2; }
  echo "fetching ${#missing[@]} missing package(s) via npm pack ..."
  # npm is a native Windows binary: it cannot parse MSYS paths like /c/...
  dest="$PKGS"
  if command -v cygpath > /dev/null 2>&1; then dest="$(cygpath -w "$PKGS")"; fi
  for spec in "${missing[@]}"; do
    npm pack "$spec" --registry "$REGISTRY" --pack-destination "$dest" > /dev/null 2>&1 \
      || echo "FETCH-FAIL $spec"
  done
  fetch_pass=$((fetch_pass + 1))
  snapshot
done

# ---- verify ----
ok=0; miss=0; bad=0
missing_tags=""; bad_tags=""
while IFS=$'\t' read -r spec bytes sha; do
  [ -n "$spec" ] || continue
  f="$(tarball_name "$spec")"
  if [ ! -f "$PKGS/$f" ]; then
    miss=$((miss + 1)); missing_tags="$missing_tags $spec"; continue
  fi
  got_size="$(lookup "$f" "$WORK/size_map.tsv")"
  got_sha="$(lookup "$f" "$WORK/sha_map.tsv")"
  if [ "$got_size" != "$bytes" ] || [ "$got_sha" != "$sha" ]; then
    bad=$((bad + 1)); bad_tags="$bad_tags $spec"; continue
  fi
  ok=$((ok + 1))

  if [ "$DO_UNPACK" = "1" ]; then
    d="$UNPACKED/${f%.tgz}"
    if [ ! -d "$d" ]; then
      mkdir -p "$d" && tar -xzf "$PKGS/$f" -C "$d" || echo "UNPACK-FAIL $spec"
    fi
  fi
done < "$WORK/list.tsv"

# ---- extras: on disk but not in manifest (informational) ----
awk -F'\t' '{print $1}' "$WORK/list.tsv" | while IFS= read -r s; do tarball_name "$s"; done \
  | sort > "$WORK/expected.txt"
find "$PKGS" -maxdepth 1 -name '*.tgz' -printf '%f\n' 2>/dev/null | sort > "$WORK/actual.txt"
extras="$(comm -13 "$WORK/expected.txt" "$WORK/actual.txt" | tr '\n' ' ')"

echo "-----"
echo "mode        : $MODE"
echo "registry    : $REGISTRY"
echo "manifest    : $MANIFEST"
echo "entries     : $total"
echo "ok          : $ok"
echo "missing     : $miss"
echo "mismatch    : $bad"
summ() {  # summ <string> -> first 5 tokens + count
  local s="$1" n
  n="$(printf '%s' "$s" | wc -w | tr -d ' ')"
  [ "$n" -eq 0 ] && { echo ""; return; }
  if [ "$n" -le 5 ]; then printf '%s\n' "$s"; else
    printf '%s ... (%s total)\n' "$(printf '%s' "$s" | tr ' ' '\n' | grep -v '^$' | head -5 | tr '\n' ' ')" "$n"; fi
}
[ -n "$missing_tags" ] && echo "missing-tag : $(summ "$missing_tags")"
[ -n "$bad_tags" ] && echo "mismatch-tag: $(summ "$bad_tags")"
[ -n "$extras" ] && echo "extras(warn): $(summ "$extras")"

if [ "$miss" -eq 0 ] && [ "$bad" -eq 0 ]; then
  echo "RESULT: PASS"
  exit 0
fi
echo "RESULT: FAIL"
exit 1
