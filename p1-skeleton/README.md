# P1 · 骨架特化

> 上级：`../README.md`

## 职责

决策 / 授权 / 路由。底子是**官方 DSH**（TypeScript）。

真正能对上的官方构造只有三处：

| 官方现成物 | 形态 | 我们要改的 |
|:--|:--|:--|
| 提交口（唯一） | `send(message, target, wakeup)`；三态门 `followup`=next-turn+唤醒 · `steer`=next-step+唤醒 · `inject`=next-step+不唤醒（`dsh-agent-loop/lib/index.js:390-405`） | 触发来源改成「本地点击 / 本地任务文件」。⚠ abort 后 `wakeup` 消息会被**隐式改投 next-turn**（同文件 `:392`），委任书语义若依赖 `target` 必须显式处理 |
| 授权（会话级） | `sandbox/mode` ∈ {`read-only`, `workspace-write`, `danger-full-access`} + `approval/policy` ∈ {`ask`, `never`}；preset 只是二者的配对层，**会话创建即钉死**（`dsh-sandbox-policy/lib/index.js:26-30`） | **任务级授权层要自建**（官方没有）：P1 为每个任务起独立 session 并把两旋钮 pin 成本层的 `authority` 值；「允许用的工具集」官方不存在（插件装配期决定），只能 P1 自管白名单 + P4 每调自查 |
| job 生命周期 | `ctx.jobs`：`JobStatus` 5 值（running/stopping/completed/killed/failed）、`JobOutcome{status, detail, output}`、`JobKindMap{bash, subagent}` 可声明合并（`dsh-jobs/lib/types/types.d.ts:14,19-33`） | 这套面向**长跑的工具调用**，不是「用户任务委派」；若要借它的 id / owner 语义，先补读 jobs 链 |

## 委任书（task file）

七个字段（正例样本 `runtime/tasks/inbox/T1.json`）：`task_id` · `task_type` · `input_ref` · `output_spec` ·
`acceptance_ref` · `authority` · `failure_schema`。

派发前校验（`runtime/p1/dispatch.mjs`）：字段齐全 → `output_spec.target_dir` ⊆ `authority.dirs` →
`output_ref` 不得在派发时出现 → `authority.tools` 必须在官方工具命名空间内。

样本里的路径相对 `p1-skeleton/runtime/`。

## 运行

```bash
cd p1-skeleton/runtime
node p1/dispatch.mjs --dry-run --task tasks/inbox/T9-chart-spec.json
```

`--dry-run` 只做派发前校验、打印工具面、写派发旁路文件，然后停 —— 不起 session、不花 token。
产物落在 `receipts/`（`*.dryrun.json` / `*.delegation.json`）。

正例 = `T9-chart-spec.json`。`T1.json` / `T7-ungateable.json` / `T8-shell.json` 是早期样本，
输入为纯文本，与当前的 minimize 契约冲突，跑它们会得到 `REJECT input/unparseable`。

## 状态

- 运行本体：`runtime/p1/dispatch.mjs`（派单校验 + 派发）· `runtime/p1-host.mjs`（JSON-RPC 宿主）· `runtime/cordis.yml`
- 工具：`runtime/tools/` 8 件（`verify-receipt.mjs` · `chart-spec.mjs` · `check-error-codes.mjs` ·
  `render-chart.py` · `export-d2l-loss.py` · `s3-handshake.mjs` · `test-chart-spec.mjs` · `error-codes-vocab.json`）
- 样本：`runtime/tasks/inbox/`（T0 反例 · T1 正例 · T3 readonly · T5 human · T6 bad-tool · T7 ungateable · T8 shell · T9 chart-spec）

## 红线

- 门禁相关改动必须有测试，且不得修改测试。
