"""Derive a slide spec from an existing deck.

Real content in, spec out: the generated spec keeps the source deck's verbatim
text (no rewriting, no invented numbers), so a re-typeset deck can be compared
against the original slide by slide.

Usage:
    python deck_to_spec.py <source.pptx> <spec.json> [--max-bullets 4]
"""

import argparse
import json
import sys

from pptx import Presentation


def slide_texts(slide):
    """Return the slide's text blocks in shape order."""
    blocks = []
    for shape in slide.shapes:
        if not shape.has_text_frame:
            continue
        text = shape.text_frame.text.strip()
        if text:
            blocks.append(text)
    return blocks


def to_spec(path, max_bullets):
    deck = Presentation(path)
    sections = []
    title = None
    subtitle = None

    for index, slide in enumerate(deck.slides):
        blocks = slide_texts(slide)
        if not blocks:
            continue
        if index == 0:
            title = blocks[0].splitlines()[0].strip()
            if len(blocks) > 1:
                subtitle = " / ".join(line.strip() for line in blocks[1].splitlines() if line.strip())[:120]
            continue

        heading = blocks[0].splitlines()[0].strip()
        bullets = []
        for block in blocks[1:]:
            for line in block.splitlines():
                line = line.strip()
                if line:
                    bullets.append(line)
        sections.append({"heading": heading, "bullets": bullets[:max_bullets]})

    return {
        "title": title or "Untitled",
        "subtitle": subtitle or "",
        "sections": sections,
    }


def main(argv):
    parser = argparse.ArgumentParser()
    parser.add_argument("source")
    parser.add_argument("target")
    parser.add_argument("--max-bullets", type=int, default=4)
    args = parser.parse_args(argv)

    spec = to_spec(args.source, args.max_bullets)
    with open(args.target, "w", encoding="utf-8") as handle:
        json.dump(spec, handle, ensure_ascii=False, indent=2)
    print(json.dumps({
        "spec": args.target,
        "title": spec["title"],
        "sections": len(spec["sections"]),
        "bullets": sum(len(s["bullets"]) for s in spec["sections"]),
    }, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
