# P3 · 验收层

> 上级：`../README.md`

## 职责

下游「结果可靠」+ 每步可读回放。**横切 P1 与 P4**，不是 P4 的子模块。

产出四字段：`artifact`（路径 + 字节数 + 摘要）· `runlog`（逐步输入/输出/耗时/决策理由，人可读）·
`selfcheck`（**逐条** PASS/FAIL，不许只给总分）· `unresolved`（未覆盖项与已知缺陷，**必填**，空着视为未完成）

## 验收意图

- 「能看见每步」：runlog + selfcheck 最小版 —— 每一步有记录、人能读懂。
- 「全程可读回放」：用户能自己复述「这一步为什么这么做」。

## 状态

`p3-acceptance/` 现有：`runlog.py` · `telemetry-probe/collector.py`。

---

## 已实现：`runlog.py`

把 dsh 会话日志（宿主自己写的 `session.v4.jsonl.zstd`）渲染成人可读回放。**不调用模型**，
所有内容来自磁盘上的既有事实，因此不会被「模型再说一遍」污染。

```
python runlog.py --file <session.v4.jsonl.zstd> [--ledger <outbound-ledger.jsonl>] \
                 [--turns 21,22] [--out <file.md>]
python runlog.py --sessions-root <root> --newest --out <file.md>
```

产物覆盖本文件上文要求的四字段：

| 字段 | 本工具怎么给 |
|:--|:--|
| `artifact` | 从 `deliverables/presented` 取路径与描述；自检段现算字节数与 sha256 |
| `runlog` | 头部（工作区/预设/模型/权限/沙箱/审批/时间跨度）+ 逐回合：要什么 / 做了什么（工具+参数+结果字节+状态）/ 外发 / 产物 / 模型自述 / 判定 |
| `selfcheck` | 逐条：产物 sha256 与日志声明比对、工具报错计数、账本回执有无 |
| `unresolved` | 末节固定列出「日志本身没有的」：隐藏推理、单工具耗时、会话外动作 |

外发两路读数不混用：

- **账本实测**（`request_total_bytes` / `tools_bytes` / `history_total_bytes`）读的是真实请求；
- **日志计算**（本回合新增正文 / 累计正文）是本工具自己的算术，只在无回执时用于参考。

⚠ `outbound-ledger.jsonl` 里的 `tool_calls` 是**自插件装载起累计**，不是本回合值
（实测：三个各含 1 次调用的回合分别记为 4/5/6）。按它读「本回合几次调用」会夸大。

---

## 回执与校验（app-session 形态）

- 跑法：app 会话（预设 `ppa-plant-protection`）→ `read` spec → `ppa_slide_build` → `present`。
- 回执形态 `origin: "app-session"`：`output_ref` / `outputs` + `runlog` 路径 +
  逐条 `selfcheck` / `degrade_level`（A）/ 非空 `unresolved`。
- 判据尺：`p1-skeleton/runtime/tools/verify-receipt.mjs` 认这个 origin（不查 `dispatched` / `message_id` /
  `tool-call=0` 三条 dispatch 侧 pin）。
- 确定性：两跑相隔 10 分钟、产物 sha256 逐位相同（实测 36,545 B，
  sha256 `348181a82be62853a3cdb9d647306123cb1a8c3964f6267d4bda9f71359e7918`）。
