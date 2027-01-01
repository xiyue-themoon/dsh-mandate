# 引导语料（C3 · P8 经验可关）

| 文件 | 是什么 |
|:--|:--|
| `guidance.json` | 引导语料 + 开关声明（唯一真源） |
| `operation-card.md` | 一页操作卡（判据④ 不在场实操用） |

## 两种引导（P8-6）

- `kind: "task"`、`switch: null` —— **任务引导**（下一步做什么），常驻，不随开关走
- `kind: "architecture"`、`switch: <id>` —— **架构引导**（为什么这么设计 / 在哪一环起作用 / 关掉失去什么），只在改配置时出现，可一键关

## 开关（P8-1 / P8-3）

- 每个 switch 声明 `default` / `downstream_dependencies` / `readout`
- 关掉哪个开关 ⇒ 挂它的引导段同时撤掉（`check-guidance.mjs` 逐开关验）

## 检查

```bash
node p5-guide/tools/check-guidance.mjs
# ① 禁词 grep「应该|建议|最好|推荐|危险|注意」= 0 命中
# ② 关掉开关后对应引导段 = 0
# ③ 开关资格声明齐全
```

## 如实记（未覆盖）

- **P8-2 未满足**：`readout` 目前是空的（对照实验没做），`check-guidance.mjs` 只报 WARN 不算 FAIL
- **开关未接进运行时 preset**：现在只有声明层 + 静态读数；`persona.prefix` 里那两句是静态文本
