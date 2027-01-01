# dsh-mandate

[中文](README.zh-CN.md) | **English**

An **authority-gated agent skeleton** built on **DeepSeek Harness (dsh)**.

Hand it a one-line request plus a data file; it produces a deliverable (chart, slide deck, document) —
through a *mandate* (task letter), a scoped authority grant, a receipt, and a replayable run log.

> Early codename: **`ppa`** — identifiers such as `ppa_chart_build`, `ppa_slide_build`, `ppa.iss`,
> `ppa-core/`, `~/.dsh/ppa/` keep that prefix. The name is historical; the skeleton itself is domain-neutral.

## What this is

dsh-mandate is a layer on top of the official DeepSeek Harness desktop app. It adds:

- **Mandate contract** — every task is a JSON task file with seven fields:
  `task_id` · `task_type` · `input_ref` · `output_spec` · `acceptance_ref` · `authority` · `failure_schema`.
- **Authority gate** — a task may write only inside `authority.dirs`; `output_spec.target_dir` outside it is
  rejected **before** any model call; `authority.tools` is validated against the official tool namespace.
- **Receipts and evidence** — every delivery carries a receipt (path, bytes, sha256), and a dsh session
  log can be replayed into a human-readable page. The `evidence-chain` skill writes down how claims are
  sourced: citation, number, and quote each traceable to an origin.
- **Capability bundle** — packaged as an official dsh bundle (no fork of official source):
  `ppa_chart_build` (spec + csv → png/svg/csv + receipt) and `ppa_slide_build` (spec → pptx).
- **Deployment** — a per-user Windows installer (Inno Setup) plus a launcher that pins a dsh profile.

## Repository structure

```
p1-skeleton/    Authority skeleton: mandate validation + dispatch, DSH JSON-RPC host, sample task files
p2-deploy/      Deployment: installer, launcher, dsh plugin bundles, dsh profile, core-file templates
p3-acceptance/  Acceptance layer: session-log replay (runlog.py), telemetry probe
p4-workflow/    Production workflow: the task-in → deliverable-out step list
p5-guide/       Guidance & domain: corpus contract, guidance statements, one-page operation card skill
skills/         Standalone skills shipped with the skeleton (evidence-chain, core-files)
scripts/        Helper scripts (official package fetch, module triage)
```

## Components

| Block | Contents |
|:--|:--|
| `p1-skeleton/runtime/` | `p1/dispatch.mjs` (task validation + dispatch) · `p1-host.mjs` (JSON-RPC host) · `cordis.yml` · `tools/` (receipt verifier, chart-spec contract, error-code vocab, deterministic renderer) · `tasks/inbox/` sample task files |
| `p2-deploy/installer/` | `ppa.iss` — Inno Setup script (per-user install, no HKLM, one uninstall entry) |
| `p2-deploy/launcher/` | `ppa-launch.cmd` · `ppa-run.mjs` · `setup-key.mjs` (launcher + first-run key setup) |
| `p2-deploy/dsh-plugins/slide-layout/` | the capability bundle: `ppa_slide_build` / `ppa_chart_build`, core-file system-prompt section, core-write guard, candidate pool, manifest index, ledger; 8 test files |
| `p2-deploy/dsh-plugins/hooks/` | session hooks (first-run guidance, md-context on every prompt) |
| `p2-deploy/profile/` | dsh profile patch (`cordis.patch.yml`), preset `ppa-plant-protection` |
| `p2-deploy/ppa-core/` | domain-neutral core-file templates: `persona.md` · `user.md` · `prefs.md` · `memory.workspace.md` · `workspace-AGENTS.md` |
| `p3-acceptance/runlog.py` | renders a dsh session log (`session.v4.jsonl.zstd`) into a human-readable replay |
| `p3-acceptance/telemetry-probe/` | session telemetry collector |
| `p4-workflow/` | the ten-step production workflow (intake → evidence → chart/slides → final check → delivery) |
| `p5-guide/` | corpus contract + checker, guidance statements (`guidance.json`), one-page operation card skill (`skills/ppa-operation-card/`) |
| `skills/evidence-chain/` | evidence-chain skill: how to source, quote and verify numbers and citations |
| `skills/core-files/` | core-files skill: the five core-file slots, where they live, who may write them, how they are read |
| `scripts/` | `fetch-refs.sh` (verify/fetch the official dsh package set) · `s1-triage.py` (package-set triage) |

## Core-file templates (five slots)

Five domain-neutral templates ship in `p2-deploy/ppa-core/`. Where they go once installed:

| Template | Target slot |
|:--|:--|
| `persona.md` | `~/.dsh/core/persona.md` — Soul: behaviour principles and red lines |
| `user.md` | `~/.dsh/core/user.md` — user profile |
| `prefs.md` | `~/.dsh/core/prefs.md` — interaction preferences |
| `memory.workspace.md` | `<workspace>/.dsh/core/memory.md` — workspace memory |
| `workspace-AGENTS.md` | `<workspace>/AGENTS.md` — execution boundary and tool limits |

How these five are read, written and versioned: `skills/core-files/SKILL.md`.

## Requirements

- **Node.js** (tests run on v24) — for the runtime, plugin tests and checkers.
- **Python 3.10+** with `python-pptx` and `matplotlib` — for the chart/slide renderers, `runlog.py`.
- **dsh (DeepSeek Harness) desktop app** — for the deployed form (the installer pins a dsh profile —
  see `p2-deploy/`). The dsh app is not bundled in this repository.

## Quick start (developers)

```bash
# 1) run the test suite (Node)
node p1-skeleton/runtime/tools/test-chart-spec.mjs
node p2-deploy/dsh-plugins/slide-layout/tests/unit.mjs
for t in p2-deploy/dsh-plugins/slide-layout/tests/*.test.mjs; do node "$t"; done
node p5-guide/tools/test-corpus-meta.mjs
node p5-guide/tools/check-guidance.mjs

# 2) dry-run a mandate (validation only, no session, no tokens)
cd p1-skeleton/runtime
node p1/dispatch.mjs --dry-run --task tasks/inbox/T9-chart-spec.json
```

## Status

Working today: mandate validation and dispatch (dry-run), the slide-layout capability bundle and its
tests, the receipt verifier, the session-log replay, the corpus contract and guidance checkers,
the Inno Setup installer and launcher.

Not included: the domain skill pack (skills beyond `ppa-operation-card` and `evidence-chain`),
the reference copy of the official dsh package set, and internal design notes.

## Issues

We will get to issues as our schedule allows — thank you for your patience.

## License

[MIT](LICENSE)
