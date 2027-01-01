# 语料目录约定（表 4 · C2 领域可替换三件之二）

> 规则：**无 `meta` 的语料不许进入检索**。

## 目录结构

```
p5-guide/corpus/
  README.md                     ← 本文（目录约定）
  <domain>/                     ← 领域目录（换领域 = 新建/改这个名字的目录）
    corpus.json                 ← 语料清单（记录数组，表 4 三字段）
    entries/<file>              ← 条目正文（entry_path 相对清单目录指向它）
  samples/
    ok-domain/                  ← 合成样本 · 正极（合法 meta）
    no-meta-domain/             ← 合成样本 · 负极（缺 meta）
```

**换领域**：新建一个 `<domain>/` 目录（放 `corpus.json` + `entries/`），骨架代码零改动。

## 记录字段（表 4）

```json
{
  "entry_path": "entries/xxx.md",
  "meta": {
    "discipline": "学科",
    "source": "来源",
    "obtained": "取得方式",
    "license": "授权状态",
    "entered_by": "录入人"
  },
  "graded_by": { "ruler": "哪条验收刻度", "result": "PASS|FAIL" }
}
```

- `entry_path`：相对 `corpus.json` 所在目录；文件必须存在
- `meta`：五个字段缺一不可、都要非空；**缺 `meta` 整个条目被拒**
- `graded_by`：验收刻度结果（`ruler` 非空，`result` ∈ `PASS|FAIL`）

## 校验器（fail-closed 闸）

```bash
node p5-guide/tools/verify-corpus-meta.mjs p5-guide/corpus/<domain>
# exit 0 = 全部条目合格（可进入检索）；exit 1 = 有被拒条目（逐条打印原因）
```

`entry_path`、`meta`、`graded_by` 任一项不合格 → 该条目 `REJECT`，整份清单 exit 1（同闸）。

## 两极测试（C2 判据）

```bash
node p5-guide/tools/test-corpus-meta.mjs
# ① ok-domain → exit 0 / RESULT: PASS
# ② no-meta-domain → exit 1 / 原因含 meta missing
```

## 样本是真合成件

`samples/` 下两条都是合成样本（不含真实语料），meta 里 `source` 已写明「合成样本」。
