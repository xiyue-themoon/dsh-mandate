# dsh-mandate · slide-layout 官方形态能力包

把 dsh-mandate 的两项能力做成 **dsh 官方 bundle 形态**：不改官方源码、不造外壳，靠 profile 的
`dsh.profile.bundles` 装配进官方 desktop app。

| 项 | 值 |
|:--|:--|
| 包名 | `@ppa/slide-layout`（`author: xiyue-themoon`） |
| 工具 | `ppa_slide_build`（spec → pptx）· `ppa_chart_build`（spec + csv → png/svg/csv + receipt） |
| 入口 | `index.js`（导出 `apply`，声明 `inject: ['tools']`） |
| 打包层 | `cordis.patch.yml` → `- insert: - id: ppa-slide-layout / name: '@ppa/slide-layout'` |
| 依赖 | 零 npm 依赖；只用本机 python（`python-pptx` + `matplotlib`） |

## 1 前置

- 官方 dsh 已可运行（开发态 `pnpm run dev:desktop`，或打包态 `win-unpacked/DeepSeek Harness.exe`）
- python 能 `import pptx, matplotlib`（本机用 `python.exe`；
  若不在 PATH 首位，给 dsh 进程设 `PPA_PYTHON` 指向它）

## 2 从零装到出件

```
1. 起 app（dev 或打包态），打开「插件」面板
2. 点「添加插件」→ 输入本目录绝对路径 → 安装
   例：p2-deploy\dsh-plugins\slide-layout
3. 该卡片出现「立即启用」→ 点它
   证据：profile 的 package.json 里 dependencies 与 dsh.profile.bundles 各多一条 @ppa/slide-layout
4. 建工作区 → 新建会话
5. 让 agent 出件，例如：
   「读取 <spec.json>，把内容原样作为 spec 传给 ppa_slide_build，out_dir 用 <dir>，file_name 用 <name>.pptx」
   「用 ppa_chart_build 画 <csv> 的 <列>，out_dir 用 <dir>」
6. 验：
   node tests/unit.mjs                 # 31 断言，含复现尺
   node <stage/tools>/verify-receipt.mjs receipt=<dir>/<stem>.receipt.json   # 15 断言
```

## 3 复现尺口径（重要）

`.pptx` 的**内容**是确定的，但 OOXML 容器给每个 entry 写了 DOS 时间戳（取自挂钟，2 秒粒度），
所以同一 spec 隔几秒生成会得到不同整文件 sha256。本包的渲染器在保存后重写容器、把条目时间戳
固定为 1980-01-01（`scripts/render_deck.py: normalize_container`），使整文件 sha256 可复现。

⇒ 判断「两次生成是否相同」必须**跨时间窗**比较（单测里刻意 sleep 3 秒）。同窗内比较是假绿。

图表侧同理：`render_chart.py` 已经用 `metadata={"Date": None}` 抹掉 SVG 日期。

## 4 preset（S2-5）

`tools/make_preset.py` 从官方 `packages/bundle/web-app/presets/standard.patch.yml` 派生受限 preset：

```
python tools/make_preset.py --standard <repo>/packages/bundle/web-app/presets/standard.patch.yml \
  --id ppa-plant-protection --name "mandate 模式" --order 2 \
  --drop tool-web,tool-office,tool-plugin-manager,tool-plugin-market,tool-cordis,delegation,planning,command-goal,tool-goal,tool-schedule
```

产物是 `- insert:` 块（**必须是 insert**，写成顶层 `- id:` 会变成「改已有行」而静默无效），
追加进 profile 的 `cordis.patch.yml` 后重启 app 生效。

校验口径：读会话日志里 `request/header.data.tools`（宿主侧真值，不问模型）：

```
python tools/inspect_session.py <sessionsRoot> --newest
```

实测：standard 会话 34–35 件工具；mandate 模式会话 17 件；差集恰为上述 10 个插件行注册的 18 件。

## 5 已知缺陷与口径

- ~~**打包态建工作区失败**~~ → **已定因并关闭（2026-11-30）**：报错
  `gateway/service-unavailable: workspace/create: active Service "workspaceController" is unavailable`
  的**根因是 `DSH_HOME/sessions/` 里存在明文 `session.v4.jsonl`**，与本包、包装配、打包运行时均无关。
  实测四变体：原样明文=失败 · 改官方 uuid 仍明文=失败 ·
  保持非官方 id 但改成 `.jsonl.zstd`=通过 · **官方自己写的会话解压成明文=失败** ⇒ 明文格式即杀手。
  机制（推断）：读取器把会话文件一律当 zstd 解压，遇明文抛异常 ⇒ 依赖链上的 `workspaceController`
  永不激活 ⇒ 整片 `workspace/*` 报服务不可用，而宿主 stdout 零输出。
  **发行纪律**：`DSH_HOME` 只放官方写入的会话；不要手工拷贝/解压会话文件进去。
  **零点击探针**：中毒时侧栏「工作区」列不出任何工作区、主区提示「选择一个工作区开始」。
- **`session.agentPreset` 字段不准**：选了 mandate 模式、UI 与工具面都变了，但会话头仍写 `standard`。
- **未用 `defineTool`**：out-of-tree 包实体在 WORKPLACE 下，Node 从真实路径向上找不到官方
  `node_modules` 链，`import '@deepseek-ai/dsh-tools'` 必失败 ⇒ 改用原生 `ToolDefinition` 注册，
  代价是没有 DSL 的自动参数校验（校验写在 `execute` 内）。

## 6 文件

```
index.js                     插件入口，两个工具
cordis.patch.yml             bundle 层，insert 本插件
core-prompt.js               核心文件五槽住 system-prompt 层（section ppa:core-files，每次装配重读）
core-guard.js                R4 写权限：五槽 write/edit 走 tools/pre-execute ask + 审计行（~/.dsh/ppa/core-write-audit.jsonl）
pool.js                      R3 备选池：ppa_pool_propose / ppa_pool_list / ppa_pool_decide（采纳落核心槽 + git commit）
summary-abort.js             压缩总结失败时硬停本轮（agent/pre-step 抛错→turn/end error，UI 有失败行 + notice 文案；manual /compact 失败不 flag）
manifest.js                  R1 日志文件组索引生成器（ppa_manifest_build 工具）
scripts/render_deck.py       spec → pptx（含容器时间戳归一化）
scripts/render_chart.py      由 p2-deploy/stage/tools/render-chart.py 复制，逐字未改
tests/unit.mjs               31 断言
tests/summary-abort.test.mjs 26 断言
tests/core-prompt.test.mjs   28 断言
tests/core-guard.test.mjs    31 断言
tests/pool.test.mjs          48 断言
../tools/                    CDP 驱动（装包/启用/发消息/选 preset）、preset 生成、会话日志读取
```

## 7 打包态复跑（2026-11-30，S2-c 定因后）

在**打包态**（`win-unpacked/DeepSeek Harness.exe`，由 `cdp-send-prompt.mjs` 驱动 app 内的 agent）复跑 S2-3/S2-4/S2-5：

| 阶段 | 读数 | 判据 |
|:--|:--|:--|
| S2-3 | 两次独立回合 + 11-29 dev 锚点，三份 36,545 B 同 sha `348181a8…359e7918` | 跨环境 + 跨时间窗整文件 sha 相等 |
| S2-4 | 3 图 × (png/svg) 6 产物 sha 全同 11-29；`verify-receipt` 各 15 PASS / 0 FAIL | 回执尺 15 断言 |
| S2-5 | 标准模式 35 件 → mandate 模式 17 件，交集 17、差集 18 件逐件对上 | 工具面 == 声明值 |

复跑要点：启动加 `--remote-debugging-port=9333`；`DSH_HOME` 必须干净（见 §5 发行纪律）；
preset 块需在**打包 profile** `~/.dsh/profiles/desktop/cordis.patch.yml` 内（11-29 只落在 dev profile，本日补齐）。

