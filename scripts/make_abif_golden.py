#!/usr/bin/env python3
"""Write a golden JSON for an AB1 file using Biopython's ABIF reader (independent of our TS parser).

Usage: python scripts/make_abif_golden.py <in.ab1> <out.golden.json> [--force]
Deterministic; refuses to overwrite an existing, different output unless --force is given.
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from Bio import SeqIO


def as_ints(v: bytes | str) -> list[int]:
    """Biopython 1.88 returns char arrays (PCON2) as bytes; older versions may return str."""
    return [ord(c) for c in v] if isinstance(v, str) else list(v)


def as_text(v: bytes | str) -> str:
    return v if isinstance(v, str) else v.decode("ascii")


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("ab1", type=Path)
    ap.add_argument("out", type=Path)
    ap.add_argument("--force", action="store_true", help="overwrite an existing, different output")
    a = ap.parse_args()
    if not a.ab1.is_file():
        print(f"ERROR: missing input: {a.ab1}", file=sys.stderr)
        return 1

    rec = SeqIO.read(a.ab1, "abi")
    raw = rec.annotations["abif_raw"]
    order = as_text(raw["FWO_1"])
    golden = {
        "sampleName": as_text(raw["SMPL1"]),  # Biopython strips the pString length byte
        "baseOrder": order,
        "bases": as_text(raw["PBAS2"]),
        "quals": as_ints(raw["PCON2"]),
        "peaks": list(raw["PLOC2"]),
        "traceLength": len(raw["DATA9"]),
        "channelHeads": {order[i]: list(raw[f"DATA{9 + i}"][:50]) for i in range(4)},
    }
    text = json.dumps(golden, indent=1) + "\n"
    if a.out.exists() and a.out.read_text() != text and not a.force:
        print(f"ERROR: {a.out} exists and differs; rerun with --force to overwrite", file=sys.stderr)
        return 1
    a.out.write_text(text)
    print(f"wrote {a.out}: {len(golden['bases'])} bases, {golden['traceLength']} trace points")
    return 0


if __name__ == "__main__":
    sys.exit(main())
