#!/usr/bin/env python
"""Export the per-epoch loss series of the d2l learning-rate-decay exercise.

Source of truth (read-only, NOT modified):
  lr_decay_comparison.py (d2l exercise)

That script prints only the FINAL state and never records per-epoch loss, so the
chart material does not exist on disk yet. This exporter replicates its math
line for line and records every epoch.

Faithfulness contract (fails the export if violated):
  - the final w / b / eta / loss of BOTH runs must round to exactly what the
    original script prints:
        fixed: w 2.0531  b 9.7727  loss 0.03    eta 0.1000
        decay: w 2.2091  b 9.1050  loss 0.47    eta 0.0240
  - there is no randomness anywhere -> two runs must produce a byte-identical
    CSV (the caller checks the sha256 of two runs).

Usage:
  python tools/export-d2l-loss.py <out.csv>
"""
import sys
from pathlib import Path

DATA = [(1, 12), (2, 14), (3, 16), (4, 18), (5, 20), (6, 22)]
EPOCHS = 200
N = len(DATA)
ETA0 = 0.1
DECAY_EVERY = 50
DECAY_FACTOR = 0.7


def train(use_decay):
    """Same loop as the original; additionally records (epoch, loss, w, b, eta).

    The recorded loss is the one the original accumulates during that epoch
    (i.e. computed with the params held at the start of the epoch, before the
    update) -- identical semantics to `total_loss` in the original.
    """
    w = b = 0.0
    eta = ETA0
    rows = []
    for epoch in range(1, EPOCHS + 1):
        if use_decay and epoch % DECAY_EVERY == 0:
            eta = eta * DECAY_FACTOR
        total_loss = 0.0
        grad_w = 0.0
        grad_b = 0.0
        for x, y_true in DATA:
            y_pred = w * x + b
            total_loss += (y_pred - y_true) ** 2 / 2
            grad_w += (y_pred - y_true) * x
            grad_b += (y_pred - y_true) * 1
        rows.append((epoch, total_loss, w, b, eta))
        w = w - eta * (grad_w / N)
        b = b - eta * (grad_b / N)
    return w, b, eta, total_loss, rows


EXPECTED = {
    "fixed_eta": {"w": 2.0531, "b": 9.7727, "loss": 0.03, "eta": 0.1000},
    "decay_eta": {"w": 2.2091, "b": 9.1050, "loss": 0.47, "eta": 0.0240},
}


def main() -> int:
    out = Path(sys.argv[1] if len(sys.argv) > 1 else "lr-decay-loss.csv")
    series = []
    for name, use_decay in (("fixed_eta", False), ("decay_eta", True)):
        w, b, eta, loss, rows = train(use_decay)
        exp = EXPECTED[name]
        got = {"w": round(w, 4), "b": round(b, 4), "loss": round(loss, 2), "eta": round(eta, 4)}
        if got != exp:
            print(f"FAIL fidelity[{name}]: got {got} expected {exp}", file=sys.stderr)
            return 1
        print(f"PASS fidelity[{name}]: {got}")
        series.append((name, rows))

    out.parent.mkdir(parents=True, exist_ok=True)
    with out.open("w", encoding="utf-8", newline="") as fh:
        fh.write("epoch,series,loss,w,b,eta\n")
        for name, rows in series:
            for epoch, loss, w, b, eta in rows:
                fh.write(f"{epoch},{name},{repr(loss)},{repr(w)},{repr(b)},{repr(eta)}\n")
    print(f"WROTE {out} rows={sum(len(r) for _, r in series)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
