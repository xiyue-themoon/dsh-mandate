# dsh-mandate

[English](README.md) | **中文**

基于 **DeepSeek Harness（dsh）** 的 **授权骨架**。

给它一句话需求加一份数据文件，它产出一件交付物（图表 / 幻灯片 / 文档）—— 走的是
**委任书**（task letter）、**受控授权**、**回执**、以及可重放的**运行回放**。

> 早期代号 **`ppa`** —— `ppa_chart_build`、`ppa_slide_build`、`ppa.iss`、`ppa-core/`、`~/.dsh/ppa/`
> 等标识符保留该前缀。名字是历史的，骨架本身与领域无关。

## 这是什么

dsh-mandate 在官方 DeepSeek Harness 桌面应用之上加了一层：

- **委任书契约** —— 每个任务是一份 JSON 任务文件，七个字段：
  `task_id` · `task_type` · `input_ref` · `output_spec` · `acceptance_ref` · `authority` · `failure_schema`。
- **授权门禁** —— 任务只能在 `authority.dirs` 内写；`output_spec.target_dir` 越界时**在模型调用之前**
  就被拒；`authority.tools` 对照官方工具命名空间校验。
- **回执与证据** —— 每件交付物带回执（路径 / 字节数 / sha256）；dsh 会话日志可渲染成人类可读的回放。
  `evidence-chain` skill 把「数字与引用怎么来的」写成工序：题录、数字、摘句各自可追到出处。
- **能力包** —— 以 dsh 官方 bundle 形态装配（不改官方源码）：`ppa_chart_build`（spec + csv →
  png/svg/csv + 回执）与 `ppa_slide_build`（spec → pptx）。
- **部署** —— Windows 用户级安装器（Inno Setup）+ 启动器，把 dsh profile 钉好。

## 仓库结构

```
p1-skeleton/    授权骨架：委任书校验 + 派单、DSH JSON-RPC 宿主、任务样本文件
p2-deploy/      部署自举：安装器、启动器、dsh 插件包、dsh profile、核心文件模板
p3-acceptance/  验收层：会话日志回放（runlog.py）、遥测探针
p4-workflow/    生产工作流：任务进 → 交付件出的工序段
p5-guide/       引导与领域：语料契约、引导语料、一页操作卡 skill
skills/         随骨架附带的独立 skill（evidence-chain、core-files）
scripts/        辅助脚本（官方包集拉取、模块分诊）
```

## 组成

| 块 | 内容 |
|:--|:--|
| `p1-skeleton/runtime/` | `p1/dispatch.mjs`（任务校验 + 派单）· `p1-host.mjs`（JSON-RPC 宿主）· `cordis.yml` · `tools/`（回执校验、chart-spec 契约、错误码词表、确定性渲染器）· `tasks/inbox/` 任务样本 |
| `p2-deploy/installer/` | `ppa.iss` —— Inno Setup 脚本（用户级安装、不写 HKLM、单条卸载项） |
| `p2-deploy/launcher/` | `ppa-launch.cmd` · `ppa-run.mjs` · `setup-key.mjs`（启动器 + 首次运行填 key） |
| `p2-deploy/dsh-plugins/slide-layout/` | 能力包：`ppa_slide_build` / `ppa_chart_build`、核心文件 system-prompt section、核心文件写守卫、备选池、manifest 索引、账本；8 个测试文件 |
| `p2-deploy/dsh-plugins/hooks/` | 会话钩子（首次引导、每次提示重读 md 上下文） |
| `p2-deploy/profile/` | dsh profile 补丁（`cordis.patch.yml`）、预设 `ppa-plant-protection` |
| `p2-deploy/ppa-core/` | 核心文件模板（五槽）：`persona.md` · `user.md` · `prefs.md` · `memory.workspace.md` · `workspace-AGENTS.md` |
| `p3-acceptance/runlog.py` | 把 dsh 会话日志（`session.v4.jsonl.zstd`）渲染成人可读回放 |
| `p3-acceptance/telemetry-probe/` | 会话遥测采集 |
| `p4-workflow/` | 十道工序（接任务 → 依据 → 图表/幻灯片 → 可信度终检 → 交付） |
| `p5-guide/` | 语料契约 + 校验器、引导语料（`guidance.json`）、一页操作卡 skill（`skills/ppa-operation-card/`） |
| `skills/evidence-chain/` | 证据链 skill：数字与引用怎么取证、怎么引、怎么核 |
| `skills/core-files/` | 核心文件 skill：五槽落点、谁可写、怎么读、怎么改 |
| `scripts/` | `fetch-refs.sh`（校验 / 拉取官方 dsh 包集）· `s1-triage.py`（包集分诊） |

## 核心文件模板（五槽）

五份领域无关的模板在 `p2-deploy/ppa-core/`。装好后的落点：

| 模板 | 落点 |
|:--|:--|
| `persona.md` | `~/.dsh/core/persona.md` —— Soul：行为原则与红线 |
| `user.md` | `~/.dsh/core/user.md` —— 用户画像 |
| `prefs.md` | `~/.dsh/core/prefs.md` —— 交互偏好 |
| `memory.workspace.md` | `<workspace>/.dsh/core/memory.md` —— 工作区记忆 |
| `workspace-AGENTS.md` | `<workspace>/AGENTS.md` —— 执行权限与工具边界 |

这五槽怎么读、谁能写、怎么版本化：见 `skills/core-files/SKILL.md`。

## 环境要求

- **Node.js**（测试在 v24 上跑）—— 跑运行时、插件测试与检查器。
- **Python 3.10+**，带 `python-pptx` 与 `matplotlib` —— 图表/幻灯片渲染器、`runlog.py`。
- **dsh（DeepSeek Harness）桌面应用** —— 部署形态用（安装器钉 dsh profile，见 `p2-deploy/`）。
  dsh 应用本体不在本仓内。

## 快速开始（开发者）

```bash
# 1) 跑测试（Node）
node p1-skeleton/runtime/tools/test-chart-spec.mjs
node p2-deploy/dsh-plugins/slide-layout/tests/unit.mjs
for t in p2-deploy/dsh-plugins/slide-layout/tests/*.test.mjs; do node "$t"; done
node p5-guide/tools/test-corpus-meta.mjs
node p5-guide/tools/check-guidance.mjs

# 2) dry-run 一份委任书（只校验，不起会话，不花 token）
cd p1-skeleton/runtime
node p1/dispatch.mjs --dry-run --task tasks/inbox/T9-chart-spec.json
```

## 状态

已可用：委任书校验与派单（dry-run）、slide-layout 能力包及其测试、回执校验器、会话日志回放、
语料契约与引导检查器、Inno Setup 安装器与启动器。

不在本仓内：领域 skill 包（`ppa-operation-card` 与 `evidence-chain` 之外的 skill）、
官方 dsh 包集的参照副本、内部设计笔记。

## Issue

我们会按日程安排酌情处理 issue —— 感谢耐心。

## License

[MIT](LICENSE)
