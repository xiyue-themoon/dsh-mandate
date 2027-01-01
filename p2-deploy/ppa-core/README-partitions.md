# ~/.dsh/ppa/ —— 跨会话文件系统分区根（用户级）

分区根在用户级 `~/.dsh/ppa/`，四区如下。

| 区 | 路径 | 放什么 | 谁能写 |
|:--|:--|:--|:--|
| inbox | `~/.dsh/ppa/inbox/` | 待处理的输入文件（用户投进来的素材、待归档草稿） | 人 / agent（越界写须授权） |
| work | `~/.dsh/ppa/work/` | 中间产物、草稿（可丢） | agent |
| core | `~/.dsh/ppa/core/` | **不再放用户级核心文件**（2026-12-17 裁：核心文件迁 `~/.dsh/core/`）；本区留作领域分区 | 人 / agent（越界写须授权） |
| pool | `~/.dsh/ppa/pool/` | R3 备选池 `pool.jsonl`（状态机：提议 / 采纳 / 驳回 / 过期） | agent 写「提议」；采纳只能由人裁 |

## 规则

- 逻辑归并：会话日志 / 外发账本 / 回执等物理文件**原地不动**，索引写 `<workspace>/.dsh/manifest.jsonl`（R1，`ppa_manifest_build` 工具生成）。
- R4 核心文件五槽落点（2026-12-17 裁 · 三层结构，取代 12-16 的 ①C + ②）：
  - 用户级（`~/.dsh/core/`，git 版本化，本目录 `git init`）：`persona.md`（Soul）· `user.md`（用户画像）· `prefs.md`（Prefs）
  - 工作区级：`<workspace>/.dsh/core/memory.md`（Memory）· `<workspace>/AGENTS.md`（执行权限与工具边界）
  - 骨架默认版 = 领域无关（不放领域角色、不放 ppa_* 工具名、不放测试路径）；领域内容只活在 L2 profile（preset `dsh-persona` + bundle 工具 + skill）。核心文件不放示例版。
- 备选池条目 schema（`pool.jsonl` 每行一条）：
  `{"id","createdAt","status","kind","text","evidence","impact","target","workspace"}`
  + 裁决后 `decidedAt / resolution / decidedBy`（采纳另加 `appliedPath / appliedCommit`）；
  `status ∈ {提议, 采纳, 驳回, 过期}`；写入通道 = `ppa_pool_propose` / `ppa_pool_list` /
  `ppa_pool_decide`（decide 走 UI 授权卡 = 人裁；采纳把正文追加进目标核心槽 + 所属 git 仓 commit）
- 五槽的读取（2026-12-17 起）：**system-prompt 层的动态 section `ppa:core-files`**
  （插件 `core-prompt.js`，每次装配从磁盘重读；`agent-instructions` 行已在该 preset 禁用）
- 写权限（2026-12-17 起）：五槽的 `write` / `edit` 走 `tools/pre-execute` 的 `ask`（UI 授权卡），
  每次命中落一行审计 `<DSH_HOME>/ppa/core-write-audit.jsonl`（插件 `core-guard.js`）
