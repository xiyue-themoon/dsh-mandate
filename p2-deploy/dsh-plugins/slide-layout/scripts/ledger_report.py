#!/usr/bin/env python3
"""Aggregate the PPA outbound ledger into one readable page per session.

Input : outbound-ledger.jsonl written by the ledger plugin
        (one line per finished turn, see ledger.js)
Output: report-<session>.md per session, plus a short stdout summary.

What the numbers mean
---------------------
* tools_bytes  - the tool schema the host attaches to every request of that
                 turn. This is a FIXED cost: it is paid again on every request.
* history_*    - a CUMULATIVE snapshot of everything the session keeps visible
                 to the model at the end of that turn (user / system /
                 assistant / tool result / tool call). Messages are re-sent on
                 each request, so this is the honest "how much stays in flight"
                 number, not a per-turn delta.
* request_total_bytes = tools_bytes + history_total_bytes. It approximates the
  size of one request at the end of the turn; the real request count per turn
  is usually higher than one (each tool step sends again).

Usage
-----
    python ledger_report.py --in C:/tmp/ppa-s3/ledger-run1/outbound-ledger.jsonl
    python ledger_report.py --in <jsonl> --out <dir>
"""

import argparse
import json
import os
from collections import defaultdict


def load(path):
    records = []
    with open(path, "r", encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if not line:
                continue
            try:
                records.append(json.loads(line))
            except json.JSONDecodeError:
                continue
    return records


def fmt_bytes(value):
    return f"{value:,} B"


def summarise_session(session_id, records):
    records.sort(key=lambda r: (r.get("turn") or 0))
    turns = len(records)
    tools = [r.get("tools_bytes") or 0 for r in records]
    history = [r.get("history_total_bytes") or 0 for r in records]
    totals = [r.get("request_total_bytes") or 0 for r in records]

    first_ts = records[0].get("ts") or ""
    last_ts = records[-1].get("ts") or ""
    model = next((f"{r.get('provider')}/{r.get('model')}" for r in records if r.get("model")), "unknown")
    tool_counts = [r.get("tool_count") or 0 for r in records]

    last = records[-1]
    cats = last.get("history_bytes") or {}
    cat_total = sum(v for v in cats.values() if isinstance(v, int)) or 1

    def share(part, whole):
        return (100.0 * part / whole) if whole else 0.0

    lines = []
    lines.append(f"# 出网台账 · {session_id}")
    lines.append("")
    lines.append(f"- 模型：`{model}`")
    lines.append(f"- 时间窗：{first_ts} → {last_ts}")
    lines.append(f"- 回合数：{turns}（账本记录粒度为回合）")
    epochs = []
    for r in records:
        tag = r.get("epoch") or "pre-epoch"
        if not epochs or epochs[-1] != tag:
            epochs.append(tag)
    lines.append(f"- 账本加载：{len(epochs)} 次（每次加载后计数从零开始，曲线上会出现回落）")
    lines.append(f"- 工具数：{tool_counts[-1]} 件（末回合）／schema 固定成本 {fmt_bytes(tools[-1])}")
    lines.append("")
    lines.append("## 1 固定成本 vs 增长成本")
    lines.append("")
    lines.append("| 回合 | 工具 schema | 历史累计 | 单请求估算 | schema 占比 |")
    lines.append("|--:|--:|--:|--:|--:|")
    for r in records:
        t = r.get("tools_bytes") or 0
        h = r.get("history_total_bytes") or 0
        tot = r.get("request_total_bytes") or (t + h)
        lines.append(
            f"| {r.get('turn')} | {fmt_bytes(t)} | {fmt_bytes(h)} | {fmt_bytes(tot)} | {share(t, tot):.1f}% |"
        )
    lines.append("")
    avg_tools = sum(tools) / turns if turns else 0
    avg_hist = sum(history) / turns if turns else 0
    avg_total = sum(totals) / turns if turns else 0
    lines.append(
        f"平均：schema {fmt_bytes(int(avg_tools))} · 历史 {fmt_bytes(int(avg_hist))} · "
        f"单请求估算 {fmt_bytes(int(avg_total))} · schema 占 {share(avg_tools, avg_total):.1f}%"
    )
    lines.append("")

    lines.append("## 2 历史构成（末回合快照）")
    lines.append("")
    lines.append("| 类别 | 字节 | 占比 |")
    lines.append("|:--|--:|--:|")
    for key in ("user", "system", "assistant", "toolResult", "toolCall"):
        value = cats.get(key) or 0
        lines.append(f"| {key} | {fmt_bytes(value)} | {share(value, cat_total):.1f}% |")
    lines.append("")

    lines.append("## 3 历史增长")
    lines.append("")
    lines.append("| 回合 | 历史累计 | 相比上一回合 |")
    lines.append("|--:|--:|--:|")
    previous = None
    current_epoch = None
    for r in records:
        epoch = r.get("epoch") or "pre-epoch"
        if current_epoch is not None and epoch != current_epoch:
            lines.append(f"| — | — | 账本重启（{epoch}）—— 计数归零 |")
            previous = None
        current_epoch = epoch
        h = r.get("history_total_bytes") or 0
        delta = "—" if previous is None else f"+{fmt_bytes(h - previous)}"
        lines.append(f"| {r.get('turn')} | {fmt_bytes(h)} | {delta} |")
        previous = h
    lines.append("")
    lines.append("## 4 口径与边界")
    lines.append("")
    lines.append("- `history_bytes` 是**该回合末的累计快照**，不是该回合的增量；消息每次请求都重发，累计才是外发量。")
    lines.append("- `单请求估算` = schema + 历史累计，按一次请求计；实际每回合的请求次数通常更多。")
    lines.append("- 账本只统计**插件加载之后**的事件：恢复的旧会话在加载前的消息不计入。")
    lines.append("- 产品遥测已于 S3-4 关闭；本台账只覆盖**模型输入**，不含模型调用本身与工具自身出网。")
    return "\n".join(lines) + "\n", {
        "session": session_id,
        "turns": turns,
        "avg_tools": int(avg_tools),
        "avg_hist": int(avg_hist),
        "avg_total": int(avg_total),
        "tools_share": share(avg_tools, avg_total),
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--in", dest="source", required=True)
    parser.add_argument("--out", dest="out_dir", default=None)
    args = parser.parse_args()

    records = load(args.source)
    if not records:
        print("no records")
        return 1

    out_dir = args.out_dir or os.path.dirname(os.path.abspath(args.source))
    os.makedirs(out_dir, exist_ok=True)

    grouped = defaultdict(list)
    for record in records:
        grouped[record.get("session_id") or "unknown"].append(record)

    for session_id, session_records in grouped.items():
        text, summary = summarise_session(session_id, session_records)
        safe = "".join(ch if ch.isalnum() or ch in "-_" else "_" for ch in session_id)
        path = os.path.join(out_dir, f"report-{safe}.md")
        with open(path, "w", encoding="utf-8") as fh:
            fh.write(text)
        print(
            f"{session_id}: turns={summary['turns']} avg_schema={summary['avg_tools']}B "
            f"avg_history={summary['avg_hist']}B schema_share={summary['tools_share']:.1f}% -> {path}"
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
