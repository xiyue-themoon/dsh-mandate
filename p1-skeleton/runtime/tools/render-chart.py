#!/usr/bin/env python
"""Deterministic chart renderer (P1 side).

Reads a validated chart-spec + the CSV it points at, renders one file into
PNG and one into SVG. Values come from the CSV only -- the spec carries no
numbers, so this renderer is the single place where data touches pixels.

  python tools/render-chart.py --spec spec.json --csv tasks/in/lr-decay-loss.csv \
                               --out-dir tasks/out [--stem lr-decay]

Exit 0 = both artifacts written; prints bytes + sha256 of each (for the receipt).
Exit 2 = bad input (missing column / non-numeric cell / empty selection).
"""
import argparse
import hashlib
import json
import sys
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
from matplotlib import font_manager  # noqa: E402

# Chinese labels must render as Chinese, not tofu. Try a short list of fonts that
# ship with Windows / conda; print the winner so a silent fallback is visible.
CJK_CANDIDATES = ["Microsoft YaHei", "SimHei", "Noto Sans CJK SC", "Source Han Sans SC", "DengXian"]


def pick_font():
    available = {f.name for f in font_manager.fontManager.ttflist}
    for name in CJK_CANDIDATES:
        if name in available:
            return name
    return None


def die(msg, code=2):
    print(f"FAIL render: {msg}", file=sys.stderr)
    raise SystemExit(code)


def load_csv(path):
    text = Path(path).read_text(encoding="utf-8").strip().splitlines()
    header = text[0].split(",")
    rows = [line.split(",") for line in text[1:] if line.strip()]
    return header, rows


def sha256_file(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--spec", required=True)
    ap.add_argument("--csv", required=True)
    ap.add_argument("--out-dir", required=True)
    ap.add_argument("--stem", default=None)
    args = ap.parse_args()

    spec = json.loads(Path(args.spec).read_text(encoding="utf-8"))
    header, rows = load_csv(args.csv)
    idx = {name: i for i, name in enumerate(header)}

    def col(name):
        if name not in idx:
            die(f"column {name!r} not in CSV header {header}")
        return idx[name]

    xi, yi, si = col(spec["x"]["column"]), col(spec["y"]["column"]), col(spec["series"]["column"])
    wanted = list(spec["series"].get("include") or [])
    if not wanted:
        die("series.include is empty")

    grouped = {name: ([], []) for name in wanted}
    for row in rows:
        key = row[si]
        if key not in grouped:
            continue
        try:
            grouped[key][0].append(float(row[xi]))
            grouped[key][1].append(float(row[yi]))
        except ValueError as exc:
            die(f"non-numeric cell in row {row}: {exc}")
    for name, (xs, ys) in grouped.items():
        if not xs:
            die(f"series {name!r} selected nothing from column {spec['series']['column']!r}")

    style = spec.get("style") or {}
    # Pick + install the CJK font BEFORE any text is laid out, otherwise
    # tight_layout() renders with the DejaVu fallback and spews tofu warnings
    # while the saved figure silently looks fine (or not).
    font = pick_font()
    if font is None:
        print("WARN render: no CJK font found — Chinese labels will render as boxes", file=sys.stderr)
    else:
        plt.rcParams["font.family"] = font
        print(f"font: {font}")
    # SVG: matplotlib generates element ids from a random salt, so two renders of
    # the same figure differ byte-wise even with the Date metadata stripped.
    # A fixed hashsalt makes the SVG reproducible (verified 2026-11-19).
    plt.rcParams["svg.hashsalt"] = "ppa"

    fig, ax = plt.subplots(figsize=(style.get("width_in", 7), style.get("height_in", 4.2)))
    labels = spec["series"].get("labels") or {}
    kind = spec.get("kind", "line")
    for name in wanted:
        xs, ys = grouped[name]
        label = labels.get(name, name)
        if kind == "line":
            ax.plot(xs, ys, label=label, linewidth=1.6)
        elif kind == "scatter":
            ax.scatter(xs, ys, label=label, s=14)
        else:
            ax.bar(xs, ys, label=label)
    if spec["y"]["scale"] == "log":
        if any(v <= 0 for _, ys in grouped.values() for v in ys):
            die("y.scale=log but the selection contains non-positive values")
        ax.set_yscale("log")
    if spec["x"]["scale"] == "log":
        ax.set_xscale("log")

    ax.set_title(spec["title"])
    ax.set_xlabel(spec["x"]["label"])
    ax.set_ylabel(spec["y"]["label"])
    if style.get("grid", True):
        ax.grid(True, which="both", alpha=0.3, linewidth=0.5)
    ax.legend()
    fig.tight_layout()

    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    stem = args.stem or Path(args.csv).stem
    png = out_dir / f"{stem}.png"
    svg = out_dir / f"{stem}.svg"

    # SVG embeds a creation date by default -> kill it so two runs can be compared.
    fig.savefig(png, dpi=style.get("dpi", 160), metadata={"Software": None})
    fig.savefig(svg, metadata={"Date": None, "Creator": None})
    plt.close(fig)

    for path in (png, svg):
        b = path.stat().st_size
        if b == 0:
            die(f"{path} is empty")
        print(f"WROTE {path} bytes={b} sha256={sha256_file(path)[:16]}…")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
