"""Deterministic PPTX renderer for the PPA slide-layout plugin.

Reads a JSON slide spec, writes one .pptx with python-pptx, and prints a single
JSON line describing the artifact (absolute path, sha256, byte size, slide
count). The deck carries no timestamps or machine-specific data, so re-running
the same spec must produce byte-identical output (this is the reproducibility
criterion for stage S2-3).

Usage:
    python render_deck.py --spec <spec.json> --out <dir> [--name <file.pptx>]
"""

import argparse
import hashlib
import json
import os
import sys
import zipfile

from pptx import Presentation

# Every OOXML container carries a per-entry DOS timestamp. python-pptx takes it
# from the wall clock, so two runs of the same spec differ in the zip headers
# even though all 54 parts are byte-identical. Rewriting the archive with a
# fixed timestamp makes the whole-file sha256 reproducible, which is what the
# stage S2-3 criterion compares.
FIXED_TIMESTAMP = (1980, 1, 1, 0, 0, 0)


def normalize_container(path):
    """Rewrite a .pptx with fixed per-entry timestamps, preserving order."""
    temp = f"{path}.normalize"
    with zipfile.ZipFile(path) as source, zipfile.ZipFile(temp, "w", zipfile.ZIP_DEFLATED) as target:
        for entry in source.infolist():
            payload = source.read(entry.filename)
            info = zipfile.ZipInfo(entry.filename, date_time=FIXED_TIMESTAMP)
            info.compress_type = entry.compress_type
            info.external_attr = entry.external_attr
            target.writestr(info, payload)
    os.replace(temp, path)


def _text(value):
    return "" if value is None else str(value)


def build(spec):
    """Build a Presentation from a spec dict. Pure: no filesystem access."""
    deck = Presentation()

    cover = deck.slides.add_slide(deck.slide_layouts[0])
    cover.shapes.title.text = _text(spec.get("title", "Untitled"))
    subtitle = spec.get("subtitle")
    if subtitle and len(cover.placeholders) > 1:
        cover.placeholders[1].text = _text(subtitle)

    for section in spec.get("sections") or []:
        slide = deck.slides.add_slide(deck.slide_layouts[1])
        slide.shapes.title.text = _text(section.get("heading", ""))
        bullets = [str(item) for item in (section.get("bullets") or [])]
        frame = slide.placeholders[1].text_frame
        if bullets:
            frame.text = bullets[0]
            for extra in bullets[1:]:
                paragraph = frame.add_paragraph()
                paragraph.text = extra
        else:
            frame.text = ""

    return deck


def main(argv):
    parser = argparse.ArgumentParser()
    parser.add_argument("--spec", required=True)
    parser.add_argument("--out", required=True)
    parser.add_argument("--name", default="deck.pptx")
    args = parser.parse_args(argv)

    with open(args.spec, "r", encoding="utf-8") as handle:
        spec = json.load(handle)

    os.makedirs(args.out, exist_ok=True)
    target = os.path.abspath(os.path.join(args.out, args.name))
    build(spec).save(target)
    normalize_container(target)

    with open(target, "rb") as handle:
        payload = handle.read()

    report = {
        "pptx": target,
        "sha256": hashlib.sha256(payload).hexdigest(),
        "bytes": len(payload),
        "slides": None,
    }

    # Slide count is reported from a fresh read so the number reflects the
    # artifact on disk rather than the in-memory object.
    report["slides"] = len(Presentation(target).slides)
    sys.stdout.write(json.dumps(report, ensure_ascii=True) + "\n")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
