#!/usr/bin/env python3
"""Convert private input tables into scrubbed public JSON + a private answer key.

Public output (committed): index.json, loci/<locus>.json, mping.json, manifest.json
Private output (git-ignored): answer_key.json
Deterministic; refuses to overwrite changed outputs without --force.

Parental variants are stored per population (`variantsByPopulation`) because the input lists them per
line x locus row and the list (and its parent labels) differs between populations at the same locus.
"""
from __future__ import annotations

import argparse
import csv
import hashlib
import json
import re
import sys
from datetime import datetime
from pathlib import Path

ASSEMBLY = "MSU7"
MPING_LEN = 430
TSD_LEN = 3
# Columns that go ONLY to the private answer key.
ANSWER_COLS = ["call_status", "quality", "support_reads", "insertion_reads", "footprint_status",
               "footprint_signature", "footprint_net_indel_bp", "kmer_validation", "analysis_flag",
               "in_cohort", "expected_excised_bp", "lines_excised_at_locus", "dropdown_label"]
# Columns that describe the locus and must agree across every row sharing a locus_id.
LOCUS_COLS = ["chrom", "site_start", "site_end", "window_start", "window_end", "window_length",
              "target_start_in_seq", "target_length", "expected_inserted_bp"]
HEADER_RE = re.compile(r"^>(\S+)\s+(\S+):(\d+)-(\d+)\s+(\S+)\s+target_in_seq=(\d+)\+(\d+)")
VARIANT_RE = re.compile(r"^(\d+):([ACGTN]+)>([ACGTN*,]+)\[([A-Za-z0-9/]+)\]$")


def log(msg: str) -> None:
    print(f"[prep_data {datetime.now().isoformat(timespec='seconds')}] {msg}")


def read_tsv(path: Path) -> list[dict[str, str]]:
    with path.open(newline="") as fh:
        return list(csv.DictReader(fh, delimiter="\t"))


def read_fasta(path: Path) -> dict[str, dict]:
    records, name, meta, seq = {}, None, None, []
    for line in path.read_text().splitlines():
        if line.startswith(">"):
            if name:
                records[name] = {**meta, "sequence": "".join(seq).upper()}
            m = HEADER_RE.match(line)
            if not m:
                raise ValueError(f"Unparseable window FASTA header: {line!r}")
            name = m.group(1)
            if name in records:
                raise ValueError(f"Duplicate window FASTA record: {name}")
            meta = {"chrom": m.group(2), "start": int(m.group(3)), "end": int(m.group(4)),
                    "assembly": m.group(5), "target_start": int(m.group(6)), "target_length": int(m.group(7))}
            seq = []
        elif line.strip():
            seq.append(line.strip())
    if name:
        records[name] = {**meta, "sequence": "".join(seq).upper()}
    return records


def parse_variants(field: str) -> list[dict]:
    out = []
    for tok in filter(None, (t.strip() for t in field.split(";"))):
        m = VARIANT_RE.match(tok)
        if not m:
            raise ValueError(f"Unparseable parental variant: {tok!r}")
        out.append({"pos": int(m.group(1)), "ref": m.group(2), "alts": m.group(3).split(","),
                    "parents": m.group(4).split("/")})
    return out


def geometry(site: dict, window_len: int) -> tuple[str, str | None]:
    src, tlen = site["site_source"], int(site["target_length"])
    inserted = int(site["expected_inserted_bp"])
    if src == "reference_genome":
        if tlen == MPING_LEN and inserted == window_len:
            return "inserted_window", None
        return "unsupported", f"reference site with target span {tlen} bp; needs instructor review"
    if src in ("nonreference", "adjacent_pair"):
        if tlen == TSD_LEN and inserted - window_len == MPING_LEN + TSD_LEN:
            return "empty_window", None
        return "unsupported", f"target span is {tlen} bp (expected {TSD_LEN} bp); needs instructor review"
    return "unsupported", f"unknown site_source {src!r}"


def locus_file(locus_id: str) -> str:
    return locus_id.replace(":", "_") + ".json"


def label(site: dict) -> str:
    return f"{site['line']} | {site['chrom']}:{int(site['site_start'])} | {site['site_feature_class'] or 'unknown'}"


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def check_window(lid: str, s: dict, w: dict) -> None:
    wlen = int(s["window_length"])
    if len(w["sequence"]) != wlen or w["end"] - w["start"] + 1 != wlen:
        raise ValueError(f"Window length mismatch for {lid}: fasta {len(w['sequence'])}, table {wlen}")
    expect = (s["chrom"], int(s["window_start"]), int(s["window_end"]),
              int(s["target_start_in_seq"]), int(s["target_length"]))
    got = (w["chrom"], w["start"], w["end"], w["target_start"], w["target_length"])
    if expect != got or w["assembly"] != ASSEMBLY:
        raise ValueError(f"Window FASTA header disagrees with table for {lid}: fasta {got} "
                         f"{w['assembly']}, table {expect} {ASSEMBLY}")


def build(args) -> tuple[dict[Path, str], dict[Path, str]]:
    sites = read_tsv(args.sites)
    windows = read_fasta(args.windows)
    features = read_tsv(args.features)
    traces = read_tsv(args.traces)
    mping = "".join(l.strip() for l in args.mping.read_text().splitlines() if not l.startswith(">")).upper()
    if len(mping) != MPING_LEN:
        raise ValueError(f"mPing length {len(mping)} != {MPING_LEN}")

    feats_by_locus: dict[str, list] = {}
    for f in features:
        feats_by_locus.setdefault(f["locus_id"], []).append({
            "type": f["type"], "geneId": f["gene_id"], "strand": f["strand"],
            "startInWindow": int(f["start_in_window"]), "endInWindow": int(f["end_in_window"]),
            "genomeStart": int(f["genome_start"]), "genomeEnd": int(f["genome_end"])})

    public: dict[Path, str] = {}
    private: dict[Path, str] = {}
    entries, answers, loci, first_row, raw_vars = [], {}, {}, {}, {}
    for s in sites:
        lid, eid, pop = s["locus_id"], s["entry_id"], s["population"]
        if eid in answers:
            raise ValueError(f"Duplicate entry_id {eid}")
        w = windows.get(lid)
        if w is None:
            raise ValueError(f"No window sequence for locus {lid}")
        check_window(lid, s, w)
        geo, reason = geometry(s, int(s["window_length"]))
        if lid not in loci:
            first_row[lid] = s
            loci[lid] = {
                "locusId": lid, "chrom": s["chrom"], "assembly": ASSEMBLY,
                "siteStart": int(s["site_start"]), "siteEnd": int(s["site_end"]),
                "windowStart": int(s["window_start"]), "windowEnd": int(s["window_end"]),
                "sequence": w["sequence"], "targetStartInSeq": int(s["target_start_in_seq"]),
                "targetLength": int(s["target_length"]),
                "geometry": geo, "unsupportedReason": reason,
                "variantsByPopulation": {},
                "features": feats_by_locus.get(lid, [])}
        else:
            ref = first_row[lid]
            for c in LOCUS_COLS:
                if s[c] != ref[c]:
                    raise ValueError(f"Locus {lid}: {c} differs between {ref['entry_id']} ({ref[c]!r}) "
                                     f"and {eid} ({s[c]!r})")
            if (geo, reason) != (loci[lid]["geometry"], loci[lid]["unsupportedReason"]):
                raise ValueError(f"Locus {lid}: geometry differs between rows ({loci[lid]['geometry']} vs {geo})")
        vfield = s["parent_variants_in_window"]
        if (lid, pop) in raw_vars:
            if raw_vars[(lid, pop)] != vfield:
                raise ValueError(f"Locus {lid}, population {pop}: parent_variants_in_window differs between rows")
        else:
            raw_vars[(lid, pop)] = vfield
            loci[lid]["variantsByPopulation"][pop] = parse_variants(vfield)
        entries.append({
            "entryId": eid, "label": label(s), "population": pop, "line": s["line"],
            "locusId": lid, "locusFile": locus_file(lid), "parentOther": s["parent_other"],
            "parentHeg4": s["parent_heg4"], "donorParents": [p for p in s["donor_parents"].split(";") if p],
            "siteSource": s["site_source"], "siteFeatureClass": s["site_feature_class"],
            "siteGenes": [g for g in s["site_genes"].split(";") if g]})
        answers[eid] = {c: s.get(c, "") for c in ANSWER_COLS}

    entries.sort(key=lambda e: (e["population"], e["line"], e["locusId"]))

    def dump(o) -> str:
        return json.dumps(o, indent=1, sort_keys=True) + "\n"

    public[Path("index.json")] = dump({"assembly": ASSEMBLY, "entries": entries})
    for lid, rec in sorted(loci.items()):
        public[Path("loci") / locus_file(lid)] = dump(rec)
    public[Path("mping.json")] = dump({"name": "mPing", "length": MPING_LEN, "sequence": mping})
    public[Path("manifest.json")] = dump({
        "assembly": ASSEMBLY, "dataVersion": "v1",
        "inputs": {p.name: sha256(p) for p in (args.sites, args.windows, args.features, args.mping)}})
    private[Path("answer_key.json")] = dump({"entries": answers, "traces": traces})
    n_unsupported = sum(1 for r in loci.values() if r["geometry"] == "unsupported")
    log(f"{len(entries)} entries, {len(loci)} loci ({n_unsupported} unsupported), {len(traces)} trace rows")
    return public, private


def check_overwrite(outputs: dict[Path, str], root: Path, force: bool) -> None:
    changed = [p for p, txt in outputs.items() if (root / p).exists() and (root / p).read_text() != txt]
    if changed and not force:
        sys.exit(f"ERROR: {len(changed)} existing output(s) in {root} differ (e.g. {changed[0]}); "
                 f"rerun with --force to overwrite.")


def write_all(outputs: dict[Path, str], root: Path) -> None:
    n_written = 0
    for p, txt in outputs.items():
        dest = root / p
        if dest.exists() and dest.read_text() == txt:
            continue
        dest.parent.mkdir(parents=True, exist_ok=True)
        tmp = dest.with_suffix(dest.suffix + ".tmp")
        tmp.write_text(txt)
        tmp.replace(dest)
        n_written += 1
    log(f"{root}: {n_written} written, {len(outputs) - n_written} unchanged")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ex = Path("input/excision_data")
    ap.add_argument("--sites", type=Path, default=ex / "excision_app_sites_v1.tsv")
    ap.add_argument("--windows", type=Path, default=ex / "excision_app_windows_v1.fa")
    ap.add_argument("--features", type=Path, default=ex / "excision_app_window_features_v1.tsv")
    ap.add_argument("--traces", type=Path, default=ex / "sanger_traces_v1.tsv")
    ap.add_argument("--mping", type=Path, default=Path("reference/mping.fa"))
    ap.add_argument("--public-out", type=Path, default=Path("public/data"))
    ap.add_argument("--private-out", type=Path, default=Path("private"))
    ap.add_argument("--force", action="store_true", help="overwrite existing outputs that differ")
    args = ap.parse_args()
    for p in (args.sites, args.windows, args.features, args.traces, args.mping):
        if not p.is_file():
            sys.exit(f"ERROR: Missing input: {p}")
    log(f"inputs: {args.sites}, {args.windows}, {args.features}, {args.traces}, {args.mping}")
    log(f"outputs: public={args.public_out} private={args.private_out} force={args.force}")
    try:
        public, private = build(args)
    except ValueError as e:
        sys.exit(f"ERROR: {e}")
    check_overwrite(public, args.public_out, args.force)
    check_overwrite(private, args.private_out, args.force)
    write_all(public, args.public_out)
    write_all(private, args.private_out)


if __name__ == "__main__":
    main()
