---
name: ppa-operation-card
description: dsh-mandate 一页操作卡 —— 怎么开始、结果在哪、出错怎么办。用户问「怎么用 / 从哪开始 / 结果在哪 / 报错怎么办」时加载。
---

# 一页操作卡 · dsh-mandate

## 一句话

把数据文件交给它，它会用工具生成图表或幻灯片，并把文件写到你指定的目录。

## 三个动作

1. 打开桌面上的 DeepSeek Harness。
2. 左侧「工作区」选一个文件夹（里面放你的数据文件，如 `.csv`）。
3. 下方输入框说一句话，例：
   `用 ppa_chart_build 把 loss.csv 画成折线图，x 轴 epoch，y 轴 loss`

## 结果在哪

- 图表：png + svg + csv，外加一份 `<stem>.receipt.json` 回执
- 幻灯片：一个 `.pptx`
- 都落在你指定的 `out_dir`（不写默认 `ppa-out`）

## 出错时

- 工具返回以 `Error` 开头的那一行 → 整行抄下来交回
- 说找不到文件 → 核对 `csv_path` / spec 的路径
