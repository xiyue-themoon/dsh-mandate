"""Read a dsh session log and print the ground-truth agent face.

The session file is a zstd-compressed JSONL stream. Two records matter here:
`session` (carries `agentPreset`) and `request/header` (carries the tool
definitions actually sent to the model). Both are host-side facts, so the tool
list is read from the log rather than asked of the model.

Usage:
    python inspect_session.py <sessionsRoot> [--newest] [--json]
    python inspect_session.py --file <session.v4.jsonl.zstd> [--json]
"""

import argparse
import glob
import json
import os
import sys

import zstandard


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


def tool_names(records):
    for record in records:
        if record.get("type") == "request/header":
            tools = record.get("data", {}).get("header", {}).get("tools") or []
            return [tool.get("name") for tool in tools if isinstance(tool, dict)]
    return []


def summarize(path):
    records = read_records(path)
    header = next((r for r in records if r.get("type") == "session"), {})
    return {
        "file": path,
        "session_id": header.get("id"),
        "created_at": header.get("createdAt"),
        "cwd": header.get("cwd"),
        "agent_preset": header.get("agentPreset"),
        "tool_count": len(tool_names(records)),
        "tools": sorted(tool_names(records)),
    }


def newest_session(root):
    files = glob.glob(os.path.join(root, "**", "session.v4.jsonl.zstd"), recursive=True)
    if not files:
        return None
    return max(files, key=os.path.getmtime)


def main(argv):
    parser = argparse.ArgumentParser()
    parser.add_argument("root", nargs="?")
    parser.add_argument("--file")
    parser.add_argument("--newest", action="store_true")
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args(argv)

    path = args.file
    if path is None:
        if not args.root:
            parser.error("give a sessions root or --file")
        path = newest_session(args.root) if args.newest else None
        if path is None:
            print("no session file found", file=sys.stderr)
            return 1

    summary = summarize(path)
    if args.json:
        print(json.dumps(summary, ensure_ascii=False, indent=2))
    else:
        print(f"file      {summary['file']}")
        print(f"preset    {summary['agent_preset']}")
        print(f"tools     {summary['tool_count']}")
        for name in summary["tools"]:
            print(f"  - {name}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
