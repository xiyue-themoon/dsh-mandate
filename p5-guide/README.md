# P5 · 引导与领域

> 上级：`../README.md`

## 职责

科普 · 提示卡 · 语料验收刻度 · 数字分身。

## 语料契约

`entry_path`（单条目路径）· `meta`（学科 / 来源 / 取得方式 / 授权状态 / 录入人）· `graded_by`（哪条刻度、PASS/FAIL）

**规则：无 `meta` 的语料不许进入检索。此条从第一天生效，不能后补。**

## 边界

- 数字分身：轻量版 = 风格样本进提示词，不做训练；**产出必须人工过一手**。

## 状态

**语料契约三件**：`corpus/README.md`（目录约定）· `tools/verify-corpus-meta.mjs`（fail-closed 闸）·
`corpus/samples/{ok-domain,no-meta-domain}`（合成样本两极）；两极测试
`node p5-guide/tools/test-corpus-meta.mjs` → `RESULT: PASS (assertions: 5)`。真实语料仍未录入（占位目录）。

**引导语料 + 开关声明**：`guidance/guidance.json` · 一页操作卡 `guidance/operation-card.md` · 检查
`tools/check-guidance.mjs`（禁词 0 命中 · 关开关对应段 0 · 声明齐全 → `RESULT: PASS (assertions: 7)`）。
未接：开关未接进运行时 preset（仅声明层 + 静态读数）。
