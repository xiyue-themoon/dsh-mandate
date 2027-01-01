"""Derive a restricted agent preset from the shipped `standard` preset.

Reads packages/bundle/web-app/presets/standard.patch.yml, drops the plugin rows
named on the command line, rewrites the preset identity, and prints the resulting
patch entry (to be appended to a profile's cordis.patch.yml).

Usage:
    python make_preset.py --standard <standard.patch.yml> --id ppa-plant-protection \
        --name "mandate 模式" --drop tool-web,tool-office,tool-plugin-manager,...
"""

import argparse
import json
import re
import sys

ENTRY = re.compile(r"^          - id: (?P<id>[A-Za-z0-9_-]+)\s*$")


def split_entries(lines):
    header = []
    entries = []
    current = None
    for line in lines:
        match = ENTRY.match(line)
        if match:
            if current is not None:
                entries.append(current)
            current = {"id": match.group("id"), "lines": [line]}
            continue
        if current is None:
            header.append(line)
        else:
            current["lines"].append(line)
    if current is not None:
        entries.append(current)
    return header, entries


def main(argv):
    parser = argparse.ArgumentParser()
    parser.add_argument("--standard", required=True)
    parser.add_argument("--id", required=True)
    parser.add_argument("--name", required=True)
    parser.add_argument("--description", default="")
    parser.add_argument("--order", default="9")
    parser.add_argument("--drop", default="")
    args = parser.parse_args(argv)

    with open(args.standard, "r", encoding="utf-8") as handle:
        lines = handle.read().splitlines()

    header, entries = split_entries(lines)
    drop = {name.strip() for name in args.drop.split(",") if name.strip()}
    kept = [entry for entry in entries if entry["id"] not in drop]
    dropped = sorted(entry["id"] for entry in entries if entry["id"] in drop)

    out = []
    # A patch file addresses existing rows with a bare `- id:`, so a NEW row must
    # be declared inside an insert block (same shape as the shipped presets).
    out.append("- insert:")
    out.append("    - id: preset-ppa")
    out.append("      name: '@deepseek-ai/dsh-agent-preset'")
    out.append("      config:")
    out.append(f"        id: {args.id}")
    # Quoting keeps values with colons or leading dashes valid YAML.
    out.append(f"        name: {json.dumps(args.name, ensure_ascii=False)}")
    if args.description:
        out.append(f"        description: {json.dumps(args.description, ensure_ascii=False)}")
    out.append(f"        order: {args.order}")
    out.append("        plugins:")
    for entry in kept:
        out.extend(entry["lines"])

    sys.stdout.write("\n".join(out).rstrip() + "\n")
    sys.stderr.write(f"kept={len(kept)} dropped={','.join(dropped) or 'none'}\n")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
