---
name: core-files
description: 核心文件管理规范 —— 五槽（persona / user / prefs / memory / AGENTS.md）的落点与三层结构、谁可写、怎么读（system-prompt 动态 section）、写守卫与审计、备选池（提议→人裁→采纳）、版本化。问「核心文件放哪 / 谁能改 / 怎么改」时加载。
---

# 核心文件管理规范

五份「行为定义」文件 —— 改它，agent 的行为就变。它们不走每轮注入，走 system-prompt 的动态 section。

## 五槽（三层）

| 槽 | 落点 | 模板（`p2-deploy/ppa-core/`） | 放什么 |
|:--|:--|:--|:--|
| persona（Soul） | `~/.dsh/core/persona.md` | `persona.md` | 行为原则与红线 |
| user | `~/.dsh/core/user.md` | `user.md` | 用户画像（首次引导按回答填） |
| prefs | `~/.dsh/core/prefs.md` | `prefs.md` | 交互偏好 |
| memory | `<workspace>/.dsh/core/memory.md` | `memory.workspace.md` | 当前工作区记忆（换工作区重写） |
| AGENTS | `<workspace>/AGENTS.md` | `workspace-AGENTS.md` | 执行权限与工具边界（一级 / 二级 / 三级判级） |

`DSH_HOME` 默认 `~/.dsh`。

## 三条硬规则

1. **骨架默认版 = 领域无关**：不放领域角色、不放 `ppa_*` 工具名、不放测试路径。
   领域内容只活在 profile 层（preset 的 persona 前缀 + bundle 工具 + skill）。
2. **核心文件不放示例版**：模板只有空槽，字段由首次引导按用户回答填写。
3. **版本化**：用户级三份（`~/.dsh/core/`）自己 `git init`；工作区级两份随 `<workspace>` 仓。

## 读：system-prompt 动态 section

- section 名 `ppa:core-files`（插件 `core-prompt.js`），**每次装配从磁盘重读**。
- 为什么不是每轮注入：每轮 `additionalContext` 重注入在上下文压缩后会产生「旧残余 + 新注入」两份内容 →
  不可逆偏移。system prompt 每次装配重算 ⇒ 压缩后不叠加，改文件下一步即生效。
- `agent-instructions` 行在该 preset 禁用（避免第二份副本）。
- 缺文件静默跳过；读失败写一行 marker，但**绝不抛**（section provider 抛错会让整个装配失败）。
- 单文件超过 `MAX_SLOT_CHARS`（24000 字符）截断并留 marker。
- 无 agent 的全局装配只给三份用户级槽（工作区两份无从确定）。

## 写：守卫 + 审计

- `core-guard.js` 监听 `tools/pre-execute`：命中五槽路径的 `write` / `edit` → 返回 `ask`（UI 授权卡）。
- `tools/post-execute` 落审计行 → `<DSH_HOME>/ppa/core-write-audit.jsonl`（每行一条 JSON）。
- 失败态 fail-closed：判不清按核心文件处理。
- **覆盖边界（如实记）**：只拦 `write` / `edit`（`apply_patch` 在 preset 中已禁）；
  `pwsh` 的写不解析命令行 → 拦不住（出工作区靠沙箱 ACL）。

## 改：备选池（R3）

- 池文件：`<DSH_HOME>/ppa/pool/pool.jsonl`（模板 `p2-deploy/ppa-core/pool.sample.jsonl`）。
- 条目 schema：`{"id","createdAt","status","kind","text","evidence","impact","target","workspace"}`
  + 裁决后 `decidedAt / resolution / decidedBy`（采纳另加 `appliedPath / appliedCommit`）。
- 状态机：`提议 → 采纳 | 驳回 | 过期`（已裁决条目不再改）。
- 三个工具：`ppa_pool_propose`（只写池）· `ppa_pool_list` · `ppa_pool_decide`
  （decide 走 `ask` 授权卡 = 人裁；采纳把 text 追加进 target 槽 + 该文件所在 git 仓 commit；
  commit 失败则回滚、状态不变）。
- **骨架内没有「读到经验就自动改行为」的路径**：未裁不生效。

## 首次引导（SessionStart hook）

- 五槽缺 → 注入「`核心文件未初始化，缺 N 份`」+ 引导：`ask_user_question` 逐项问 → 生成五份初版 →
  逐份确认 → 用户确认后才写；已存在的槽不覆盖（除非用户要求）；不得预填任何路径 / 文件名 / 用户信息。

## 分区根（R2，用户级 `~/.dsh/ppa/`）

| 区 | 路径 | 放什么 | 谁能写 |
|:--|:--|:--|:--|
| inbox | `~/.dsh/ppa/inbox/` | 待处理的输入文件 | 人 / agent（越界须授权） |
| work | `~/.dsh/ppa/work/` | 中间产物、草稿 | agent |
| core | `~/.dsh/ppa/core/` | 领域分区（**不再放用户级核心文件**） | 人 / agent（越界须授权） |
| pool | `~/.dsh/ppa/pool/` | 备选池 `pool.jsonl` | agent 写「提议」；采纳只能由人裁 |

另见：`p2-deploy/ppa-core/README-partitions.md`。
