#!/usr/bin/env python3
"""Turn a dsh session log into a human-readable replay (PPA P3 acceptance layer).

The session file is a zstd-compressed JSONL stream written by the host. Everything
in this replay comes from host-side facts already on disk: user messages, model
tool calls, tool results, presented deliverables, permission/sandbox settings and
turn outcomes. No model is called, so the replay cannot be "explained away" by
re-describing what happened.

Usage:
    python runlog.py --file <session.v4.jsonl.zstd> [--out <file.md>] [--lang zh]
    python runlog.py --sessions-root <root> --newest [--out <file.md>]

Console output is English. The generated markdown is written as UTF-8.
"""

import argparse
import glob
import hashlib
import json
import os
import re
import sys
from datetime import datetime

try:
    import zstandard
except ImportError:  # pragma: no cover
    print("FATAL: missing dependency 'zstandard' (pip install zstandard)", file=sys.stderr)
    raise SystemExit(3)


def read_records(path):
    with open(path, "rb") as handle:
        data = zstandard.ZstdDecompressor().stream_reader(handle, read_across_frames=True).read()
    records = []
    for line in data.decode("utf-8", "replace").splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            records.append(json.loads(line))
        except json.JSONDecodeError:
            continue
    return records


def text_of(message):
    parts = []
    for block in message.get("content") or []:
        if isinstance(block, dict) and block.get("type") == "text":
            parts.append(block.get("text") or "")
    return "\n".join(parts).strip()


def clip(text, limit):
    text = (text or "").replace("\r\n", "\n").strip()
    if len(text) <= limit:
        return text
    return text[:limit].rstrip() + " ...(截断，原 %d 字符)" % len(text)


def one_line(text, limit=90):
    flat = " ".join((text or "").split())
    return flat if len(flat) <= limit else flat[:limit] + "…"


def byte_len(value):
    try:
        return len(json.dumps(value, ensure_ascii=False).encode("utf-8"))
    except (TypeError, ValueError):
        return 0


def turn_boundaries(records):
    """Split records into turns, keeping every record in order."""
    turns = []
    current = None
    for rec in records:
        kind = rec.get("type")
        if kind == "turn/start":
            current = {"index": (rec.get("data") or {}).get("turn"), "records": [rec]}
            turns.append(current)
            continue
        if current is not None:
            current["records"].append(rec)
            if kind == "turn/end":
                current = None
    return turns


def outbound_estimate(records):
    """Bytes this turn put on the wire, computed from the log's own text.

    Counts every model-visible string (injected context included, because it really
    is sent) plus the tool schema carried by the turn's request header. This is a
    different source from the ledger receipts, which read the actual request, so the
    two numbers are expected to be close but not identical.
    """
    text_bytes = 0
    schema_bytes = 0
    schema_count = 0
    for rec in records:
        kind = rec.get("type")
        data = rec.get("data") or {}
        if kind == "user/message":
            text_bytes += byte_len(text_of(data))
        elif kind == "system/message":
            text_bytes += byte_len(text_of(data.get("message") or {}))
        elif kind == "assistant/message":
            text_bytes += byte_len(text_of(data.get("message") or {}))
        elif kind == "tool/result":
            text_bytes += byte_len(text_of(data.get("message") or {}))
        elif kind == "request/header":
            tools = ((data.get("header") or {}).get("tools")) or []
            if tools:
                schema_bytes = max(schema_bytes, byte_len(tools))
                schema_count = max(schema_count, len(tools))
    return {"text_bytes": text_bytes, "schema_bytes": schema_bytes,
            "schema_count": schema_count, "total": text_bytes + schema_bytes}


def summarize_turn(turn):
    records = turn["records"]
    out = {
        "index": turn["index"],
        "asks": [],
        "says": [],
        "tools": [],
        "files": [],
        "end": None,
        "start_ms": records[0].get("time"),
        "end_ms": None,
        "outbound": outbound_estimate(records),
    }
    call_args = {}
    for rec in records:
        kind = rec.get("type")
        data = rec.get("data") or {}
        if kind == "turn/end":
            out["end"] = (data.get("reason") or {}).get("kind") or "unknown"
            out["end_ms"] = rec.get("time")
        elif kind == "user/message":
            txt = text_of(data)
            # Only human-authored messages count. The host also appends injected
            # context as user-role messages (runtime-context / skill-catalog /
            # time-context) plus real user messages; source.kind separates them.
            source_kind = (data.get("source") or {}).get("kind")
            if source_kind != "user" or not txt:
                continue
            out["asks"].append(txt)
        elif kind == "assistant/message":
            txt = text_of(data.get("message") or {})
            if txt:
                out["says"].append(txt)
        elif kind == "tool/call":
            call_id = data.get("callId")
            try:
                args = json.loads(data.get("arguments") or "{}")
            except json.JSONDecodeError:
                args = {"_raw": data.get("arguments")}
            entry = {"name": data.get("name"), "args": args, "result_bytes": None, "status": "未返回"}
            call_args[call_id] = entry
            out["tools"].append(entry)
        elif kind == "tool/result":
            payload = data.get("message") or {}
            call_id = (
                data.get("toolCallId")
                or payload.get("toolCallId")
                or ((payload.get("source") or {}).get("callId"))
            )
            entry = call_args.get(call_id)
            if entry is None:
                continue
            body = text_of(payload)
            entry["status"] = "error" if (payload.get("isError") or data.get("isError")) else "ok"
            entry["result_bytes"] = len(body.encode("utf-8"))
            entry["result_head"] = one_line(body, 70)
            entry["sha_claims"] = re.findall(r"\b[0-9a-f]{64}\b", body)
        elif kind == "deliverables/presented":
            for item in data.get("files") or []:
                out["files"].append(item)
    return out


def hours_span(records):
    times = [r.get("time") for r in records if isinstance(r.get("time"), int)]
    if not times:
        return "未知"
    start = datetime.fromtimestamp(min(times) / 1000).strftime("%Y-%m-%d %H:%M:%S")
    end = datetime.fromtimestamp(max(times) / 1000).strftime("%Y-%m-%d %H:%M:%S")
    return "%s → %s" % (start, end)


def load_ledger(path):
    """Ledger receipts keyed by turn number (last receipt wins)."""
    receipts = {}
    if not path:
        return receipts
    if not os.path.exists(path):
        print("WARN: ledger file not found: %s" % path, file=sys.stderr)
        return receipts
    with open(path, encoding="utf-8") as handle:
        for line in handle:
            line = line.strip()
            if not line:
                continue
            try:
                rec = json.loads(line)
            except json.JSONDecodeError:
                continue
            turn = rec.get("turn")
            if isinstance(turn, int):
                receipts[turn] = rec
    return receipts


def render(records, path, ledger=None, turn_filter=None):
    ledger = ledger or {}
    turn_filter = turn_filter or None
    meta = {"id": "?", "cwd": "?", "preset": "?", "model": "?", "policy": "?", "sandbox": "?", "title": ""}
    tools_schema = None
    for rec in records:
        kind = rec.get("type")
        data = rec.get("data") or {}
        if kind == "session":
            meta["id"] = rec.get("id", "?")
            meta["cwd"] = rec.get("cwd", "?")
            meta["preset"] = rec.get("agentPreset", "?")
        elif kind == "permission/preset":
            meta["policy_preset"] = data.get("preset")
        elif kind == "sandbox/mode":
            meta["sandbox"] = data.get("mode")
        elif kind == "approval/policy":
            meta["policy"] = data.get("policy")
        elif kind == "request/context":
            meta["model"] = "%s / %s" % (data.get("provider"), data.get("model"))
        elif kind == "request/header" and tools_schema is None:
            tools = ((data.get("header") or {}).get("tools")) or []
            tools_schema = {"count": len(tools), "bytes": byte_len(tools)}
        elif kind == "session/title":
            meta["title"] = data.get("title") or meta["title"]

    turns = [summarize_turn(t) for t in turn_boundaries(records)]
    # Cumulative text bytes up to the end of each turn: what the next request would
    # have to carry as history (the ledger measures this directly; this is the log's
    # own arithmetic, used only when no receipt exists for that turn).
    running = 0
    for turn in turns:
        running += turn["outbound"]["text_bytes"]
        turn["outbound"]["cum_text_bytes"] = running
    if turn_filter:
        turns = [t for t in turns if t["index"] in turn_filter]
    tool_total = sum(len(t["tools"]) for t in turns)
    errors = [tool for t in turns for tool in t["tools"] if tool["status"] == "error"]
    files = [f for t in turns for f in t["files"]]

    lines = []
    title = meta["title"] or meta["id"]
    if turn_filter and turns:
        title = "%s（回合 %s）" % (one_line(turns[0]["asks"][0] if turns[0]["asks"] else title, 40), ",".join(str(t["index"]) for t in turns))
    lines.append("# 回放 · %s" % title)
    lines.append("")
    lines.append("> 来源会话：`%s`" % meta["id"])
    lines.append("> 工作区：`%s` · 预设：`%s` · 模型：`%s`" % (meta["cwd"], meta["preset"], meta["model"]))
    lines.append("> 权限：`%s` · 沙箱：`%s` · 审批：`%s`" % (meta.get("policy_preset") or "?", meta["sandbox"], meta["policy"]))
    lines.append("> 时间跨度：%s · 记录 %d 条" % (hours_span(records), len(records)))
    lines.append("> 一句话：%d 个回合 · %d 次工具调用 · %d 件产物 · %d 次工具报错"
                 % (len(turns), tool_total, len(files), len(errors)))
    if turn_filter:
        lines.append("> 本文件只含选定回合（%s）；会话本身共 %d 个回合。"
                     % (",".join(str(t["index"]) for t in turns), len(turn_boundaries(records))))
    lines.append("")
    lines.append("本文件由 `p3-acceptance/runlog.py` 从会话日志直读生成，不经过模型复述。"
                 "文中「模型自述」段是模型当时写下的原文，未作改写；模型没有写理由的地方标「未给出理由」，不补猜。")
    lines.append("")

    for turn in turns:
        lines.append("## 回合 %s ｜ %s" % (turn["index"], one_line(turn["asks"][0] if turn["asks"] else "(无用户消息)")))
        lines.append("")
        if turn["asks"]:
            lines.append("**要什么**")
            for ask in turn["asks"]:
                lines.append("")
                lines.append("```")
                lines.append(clip(ask, 500))
                lines.append("```")
            lines.append("")
        if turn["tools"]:
            lines.append("**做了什么**")
            lines.append("")
            lines.append("| # | 工具 | 关键参数 | 结果字节 | 状态 | 结果开头 |")
            lines.append("|--:|:--|:--|--:|:--|:--|")
            for i, tool in enumerate(turn["tools"], 1):
                args = tool["args"] if isinstance(tool["args"], dict) else {}
                shown = ", ".join("%s=%s" % (k, one_line(str(v), 46)) for k, v in list(args.items())[:3])
                lines.append("| %d | `%s` | %s | %s | %s | %s |" % (
                    i, tool["name"], shown.replace("|", "/") or "—",
                    tool["result_bytes"] if tool["result_bytes"] is not None else "—",
                    tool["status"], (tool.get("result_head") or "").replace("|", "/")))
            lines.append("")
        est = turn["outbound"]
        receipt = ledger.get(turn["index"])
        lines.append("**外发（这一回合并发了什么）**")
        lines.append("")
        lines.append("- 本回合新增正文 %s B；累计正文（至本回合末）%s B"
                     % (format(est["text_bytes"], ","), format(est.get("cum_text_bytes") or 0, ",")))
        if receipt and receipt.get("tool_count"):
            lines.append("- 工具 schema %s B（%d 件，账本实测）"
                         % (format(receipt.get("tools_bytes") or 0, ","), receipt.get("tool_count")))
        elif tools_schema:
            lines.append("- 工具 schema %s B（%d 件，取会话内 request/header 实测）"
                         % (format(tools_schema["bytes"], ","), tools_schema["count"]))
        if receipt:
            lines.append("- 账本实测（读取真实请求）：`request_total_bytes=%s` · `tools_bytes=%s` · `history_total_bytes=%s`"
                         % (format(receipt.get("request_total_bytes") or 0, ","),
                            format(receipt.get("tools_bytes") or 0, ","),
                            format(receipt.get("history_total_bytes") or 0, ",")))
        else:
            lines.append("- 账本实测：**本回合无回执**（该回合早于账本插件装载，或账本未运行）")
        lines.append("")
        if turn["files"]:
            lines.append("**产物**")
            lines.append("")
            for item in turn["files"]:
                lines.append("- `%s` —— %s" % (item.get("path"), item.get("description") or ""))
            lines.append("")
        claims = set()
        for tool in turn["tools"]:
            for value in tool.get("sha_claims") or []:
                claims.add(value)
        lines.append("**自检（本工具现算，不采信日志里的自述）**")
        lines.append("")
        if turn["files"]:
            for item in turn["files"]:
                target = item.get("path")
                if not target or not os.path.exists(target):
                    lines.append("- `%s`：**文件不存在（现算失败）**" % target)
                    continue
                with open(target, "rb") as handle:
                    digest = hashlib.sha256(handle.read()).hexdigest()
                verdict = "与日志声明的 sha256 一致" if digest in claims else (
                    "日志未声明 sha256" if not claims else "**与日志声明的 sha256 不一致**")
                lines.append("- `%s`：%s B · sha256 `%s…` —— %s"
                             % (os.path.basename(target), format(os.path.getsize(target), ","),
                                digest[:16], verdict))
        else:
            lines.append("- 本回合无 present 产物")
        lines.append("- 工具报错：%d 次" % sum(1 for t in turn["tools"] if t["status"] == "error"))
        lines.append("- 账本回执：%s" % ("有（turn=%s）" % receipt.get("turn") if receipt else "无"))
        lines.append("")
        lines.append("**模型自述（为什么这么做）**")
        lines.append("")
        if turn["says"]:
            for say in turn["says"]:
                lines.append("> " + clip(say, 400).replace("\n", "\n> "))
        else:
            lines.append("> （本回合模型未给出理由）")
        lines.append("")
        lines.append("**判定**：`%s`" % turn["end"])
        lines.append("")

    lines.append("## 汇总")
    lines.append("")
    lines.append("| 项 | 读数 |")
    lines.append("|:--|:--|")
    lines.append("| 回合数 | %d |" % len(turns))
    lines.append("| 工具调用 | %d 次 |" % tool_total)
    ledger_turns = [t["index"] for t in turns if t["index"] in ledger]
    ledger_tool = None
    for idx in ledger_turns:
        if ledger[idx].get("tool_count"):
            ledger_tool = ledger[idx]
    if ledger_tool:
        lines.append("| 工具面（账本实测） | %d 件 / %s B |" % (ledger_tool.get("tool_count"), format(ledger_tool.get("tools_bytes") or 0, ",")))
    elif tools_schema:
        lines.append("| 工具面 schema | %d 件 / %s B（首个 request/header 实测） |" % (tools_schema["count"], format(tools_schema["bytes"], ",")))
    lines.append("| 产物 | %d 件 |" % len(files))
    lines.append("| 工具报错 | %d 次 |" % len(errors))
    lines.append("| 正文新增合计（本文件所选回合） | %s B |" % format(sum(t["outbound"]["text_bytes"] for t in turns), ","))
    if ledger_turns:
        req_total = sum((ledger[i].get("request_total_bytes") or 0) for i in ledger_turns)
        lines.append("| 请求上行合计（账本实测） | %s B，覆盖 %d 回合 |" % (format(req_total, ","), len(ledger_turns)))
    lines.append("| 账本回执 | %d / %d 回合有实测回执 |" % (len([t for t in turns if t["index"] in ledger]), len(turns)))
    lines.append("")
    if files:
        lines.append("**产物清单**")
        lines.append("")
        for item in files:
            lines.append("- `%s`" % item.get("path"))
        lines.append("")
    if errors:
        lines.append("**报错清单**")
        lines.append("")
        for tool in errors:
            lines.append("- `%s`：%s" % (tool["name"], tool.get("result_head") or ""))
        lines.append("")
    lines.append("**unresolved（未覆盖项与已知缺陷，必填）**")
    lines.append("")
    lines.append("- 模型的隐藏推理过程（日志只存正文与工具调用，不存 thinking）")
    lines.append("- 每次工具调用的耗时（只能取到 step 的起止时间戳，未拆分到单工具）")
    lines.append("- 会话外发生的事（人工在界面上的点击、你在别处跑的脚本）")
    lines.append("")
    return "\n".join(lines)


def pick_file(args):
    if args.file:
        return args.file
    if not args.sessions_root:
        print("FATAL: need --file or --sessions-root", file=sys.stderr)
        raise SystemExit(2)
    pattern = os.path.join(args.sessions_root, "*", "session.v4.jsonl.zstd")
    found = glob.glob(pattern)
    if not found:
        print("FATAL: no session.v4.jsonl.zstd under %s" % args.sessions_root, file=sys.stderr)
        raise SystemExit(2)
    if args.newest:
        found.sort(key=os.path.getmtime, reverse=True)
    return found[0]


def main():
    parser = argparse.ArgumentParser(description="Render a dsh session log as a readable replay.")
    parser.add_argument("--file")
    parser.add_argument("--sessions-root")
    parser.add_argument("--newest", action="store_true")
    parser.add_argument("--out")
    parser.add_argument("--ledger", help="outbound-ledger.jsonl to merge as measured receipts")
    parser.add_argument("--turns", help="comma-separated turn numbers to include (default: all)")
    args = parser.parse_args()

    turn_filter = None
    if args.turns:
        turn_filter = set(int(x) for x in args.turns.replace(" ", "").split(",") if x)

    path = pick_file(args)
    records = read_records(path)
    if not records:
        print("FATAL: no records in %s" % path, file=sys.stderr)
        raise SystemExit(1)
    markdown = render(records, path, load_ledger(args.ledger), turn_filter)
    if args.out:
        with open(args.out, "w", encoding="utf-8", newline="\n") as handle:
            handle.write(markdown)
        print("wrote %s (%d bytes, %d records)" % (args.out, len(markdown.encode("utf-8")), len(records)))
    else:
        print(markdown)


if __name__ == "__main__":
    main()
