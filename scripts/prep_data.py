#!/usr/bin/env python3
"""Convert private input tables into scrubbed public JSON + a private answer key.

Public output (committed): index.json, loci/<locus>.json, regions/<locus>.json, mping.json, manifest.json
Private output (git-ignored): answer_key.json
Deterministic; refuses to overwrite changed outputs without --force.

Where a site sits relative to genes (site_feature_class, site_genes) is private: students work it out from the
gene-model features. Derived feature rows (Nkb_upstream/downstream, intergenic) are dropped for the same reason.

regions/<locus>.json: whole MSU7 gene models (gene > mRNA > exon/CDS/UTR/intron) overlapping
[site_start - REGION_FLANK, site_end + REGION_FLANK] clipped to the chromosome (fai), for the genome browser.
Streamed once from the full GFF; derived pipeline windows are never read into it.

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
               "in_cohort", "expected_excised_bp", "lines_excised_at_locus", "dropdown_label",
               "site_feature_class", "site_genes"]
# Only gene-model feature types are public; derived pipeline classes (1kb_upstream, intergenic, ...) give the
# site's gene context away.
GENE_MODEL_TYPES = ("gene", "mRNA", "exon", "CDS", "five_prime_UTR", "three_prime_UTR", "intron")
REGION_FLANK = 10_000
# GFF child type -> key in a region transcript.
CHILD_KEYS = {"exon": "exons", "CDS": "cds", "five_prime_UTR": "fivePrimeUtr", "three_prime_UTR": "threePrimeUtr",
              "intron": "introns"}
# Columns that describe the locus and must agree across every row sharing a locus_id.
LOCUS_COLS = ["chrom", "site_start", "site_end", "window_start", "window_end", "window_length",
              "target_start_in_seq", "target_length", "expected_inserted_bp"]
SITE_REQUIRED = ["entry_id", "population", "line", "parent_other", "parent_heg4", "locus_id", "donor_parents",
                 "site_source", *LOCUS_COLS, "parent_variants_in_window", "site_feature_class", "site_genes",
                 *ANSWER_COLS]
FEATURE_REQUIRED = ["locus_id", "type", "gene_id", "strand", "start_in_window", "end_in_window",
                    "genome_start", "genome_end"]
TRACE_REQUIRED = ["trace_path", "entry_id"]
HEADER_RE = re.compile(r"^>(\S+)\s+(\S+):(\d+)-(\d+)\s+(\S+)\s+target_in_seq=(\d+)\+(\d+)")
VARIANT_RE = re.compile(r"^(\d+):([ACGTN]+)>([ACGTN*,]+)\[([A-Za-z0-9/]+)\]$")


def log(msg: str) -> None:
    print(f"[prep_data {datetime.now().isoformat(timespec='seconds')}] {msg}")


def read_tsv(path: Path, required: list[str]) -> list[dict[str, str]]:
    with path.open(newline="", encoding="utf-8") as fh:
        reader = csv.DictReader(fh, delimiter="\t")
        missing = [c for c in dict.fromkeys(required) if c not in (reader.fieldnames or [])]
        if missing:
            raise ValueError(f"{path}: missing required column(s): {', '.join(missing)}")
        return list(reader)


def to_int(rec: dict, col: str, where: str) -> int:
    try:
        return int(rec[col])
    except ValueError:
        raise ValueError(f"{where}: column {col} is not an integer: {rec[col]!r}") from None


def read_fasta(path: Path) -> dict[str, dict]:
    records, name, meta, seq = {}, None, None, []
    for line in path.read_text(encoding="utf-8").splitlines():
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


def parse_variants(field: str, window_start: int, window_end: int) -> list[dict]:
    """Parse `pos:REF>ALT[P1/P2]` tokens; `partial` = REF span not fully inside the window."""
    out = []
    for tok in filter(None, (t.strip() for t in field.split(";"))):
        m = VARIANT_RE.match(tok)
        if not m:
            raise ValueError(f"Unparseable parental variant: {tok!r}")
        pos, ref = int(m.group(1)), m.group(2)
        out.append({"pos": pos, "ref": ref, "alts": m.group(3).split(","), "parents": m.group(4).split("/"),
                    "partial": not (window_start <= pos and pos + len(ref) - 1 <= window_end)})
    return out


def geometry(site: dict, window_len: int) -> tuple[str, str | None]:
    src, tlen = site["site_source"], to_int(site, "target_length", site["entry_id"])
    inserted = to_int(site, "expected_inserted_bp", site["entry_id"])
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
    return f"{site['line']} | {site['chrom']}:{to_int(site, 'site_start', site['entry_id'])}"


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def read_fai(path: Path) -> dict[str, int]:
    out = {}
    for i, line in enumerate(path.read_text(encoding="utf-8").splitlines(), start=1):
        if line.strip():
            cols = line.split("\t")
            try:
                out[cols[0]] = int(cols[1])
            except (IndexError, ValueError):
                raise ValueError(f"{path} line {i}: unparseable fai line {line!r}") from None
    return out


def gff_attrs(field: str) -> dict[str, str]:
    return dict(kv.split("=", 1) for kv in field.strip().strip(";").split(";") if "=" in kv)


def build_regions(gff: Path, fai: Path, sites: dict[str, tuple[str, int, int]]) -> dict[str, dict]:
    """Gene models overlapping each locus region. `sites`: locus_id -> (chrom, site_start, site_end).

    One pass over the GFF: gene and mRNA rows are kept for every chromosome with a locus; child rows
    (exon/CDS/UTR/intron) are kept keyed by their Parent transcript, then linked at the end (children may
    precede their gene line in a position-sorted file). Derived types are skipped while reading.
    """
    lengths = read_fai(fai)
    regions: dict[str, dict] = {}
    by_chrom: dict[str, list[tuple[int, int, str]]] = {}
    for lid, (chrom, s0, s1) in sites.items():
        if chrom not in lengths:
            raise ValueError(f"Locus {lid}: chromosome {chrom} not in fai {fai}")
        rs, re_ = max(1, s0 - REGION_FLANK), min(lengths[chrom], s1 + REGION_FLANK)
        regions[lid] = {"locusId": lid, "chrom": chrom, "assembly": ASSEMBLY, "regionStart": rs,
                        "regionEnd": re_, "site": {"start": s0, "end": s1}, "genes": []}
        by_chrom.setdefault(chrom, []).append((rs, re_, lid))
    genes: dict[str, tuple[str, str, int, int]] = {}          # id -> (chrom, strand, start, end)
    mrnas: dict[str, list[tuple[str, int, int]]] = {}         # gene id -> [(mRNA id, start, end)]
    children: dict[str, list[tuple[str, int, int]]] = {}      # mRNA id -> [(type, start, end)]
    with gff.open(encoding="utf-8") as fh:
        for n, line in enumerate(fh, start=1):
            if line.startswith("#") or not line.strip():
                continue
            cols = line.rstrip("\n").split("\t")
            if len(cols) != 9:
                raise ValueError(f"{gff} line {n}: expected 9 columns, got {len(cols)}")
            chrom, typ = cols[0], cols[2]
            if chrom not in by_chrom or (typ not in CHILD_KEYS and typ not in ("gene", "mRNA")):
                continue
            try:
                start, end = int(cols[3]), int(cols[4])
            except ValueError:
                raise ValueError(f"{gff} line {n}: non-integer start/end") from None
            a = gff_attrs(cols[8])

            def attr(key: str) -> str:
                if not a.get(key):
                    raise ValueError(f"{gff} line {n}: {typ} row has no {key} attribute")
                return a[key]

            if typ == "gene":
                genes[attr("ID")] = (chrom, cols[6], start, end)
            elif typ == "mRNA":
                tid = attr("ID")
                for parent in attr("Parent").split(","):
                    mrnas.setdefault(parent, []).append((tid, start, end))
            else:
                for parent in attr("Parent").split(","):
                    if parent:
                        children.setdefault(parent, []).append((typ, start, end))
    for gid, (chrom, strand, gs, ge) in genes.items():
        hits = [lid for rs, re_, lid in by_chrom[chrom] if gs <= re_ and ge >= rs]
        if not hits:
            continue
        transcripts = []
        for tid, ts, te in mrnas.get(gid, []):
            t = {"id": tid, "start": ts, "end": te, **{k: [] for k in CHILD_KEYS.values()}}
            for typ, cs, ce in children.get(tid, []):
                t[CHILD_KEYS[typ]].append([cs, ce])
            for k in CHILD_KEYS.values():
                t[k].sort()
            transcripts.append(t)
        transcripts.sort(key=lambda t: t["id"])   # isoform order (.1, .2, ...)
        for lid in hits:
            regions[lid]["genes"].append({"id": gid, "strand": strand, "start": gs, "end": ge,
                                          "transcripts": transcripts})
    for r in regions.values():
        r["genes"].sort(key=lambda g: (g["start"], g["end"], g["id"]))
    return regions


def check_window(lid: str, s: dict, w: dict) -> None:
    eid = s["entry_id"]
    if w["assembly"] != ASSEMBLY:
        raise ValueError(f"Window FASTA record {lid}: assembly {w['assembly']!r}, expected {ASSEMBLY}")
    wlen = to_int(s, "window_length", eid)
    if len(w["sequence"]) != wlen or w["end"] - w["start"] + 1 != wlen:
        raise ValueError(f"Window length mismatch for {lid}: fasta {len(w['sequence'])}, table {wlen}")
    expect = (s["chrom"], to_int(s, "window_start", eid), to_int(s, "window_end", eid),
              to_int(s, "target_start_in_seq", eid), to_int(s, "target_length", eid))
    got = (w["chrom"], w["start"], w["end"], w["target_start"], w["target_length"])
    if expect != got:
        raise ValueError(f"Window FASTA header disagrees with table for {lid}: fasta {got}, table {expect}")


def build(args) -> tuple[dict[Path, str], dict[Path, str]]:
    sites = read_tsv(args.sites, SITE_REQUIRED)
    windows = read_fasta(args.windows)
    features = read_tsv(args.features, FEATURE_REQUIRED)
    traces = read_tsv(args.traces, TRACE_REQUIRED)
    mping = "".join(l.strip() for l in args.mping.read_text(encoding="utf-8").splitlines() if not l.startswith(">")).upper()
    if len(mping) != MPING_LEN:
        raise ValueError(f"mPing length {len(mping)} != {MPING_LEN}")

    feats_by_locus: dict[str, list] = {}
    dropped_types: dict[str, int] = {}
    for i, f in enumerate(features, start=2):
        where = f"{args.features} line {i} ({f['locus_id']})"
        if f["type"] not in GENE_MODEL_TYPES:
            dropped_types[f["type"]] = dropped_types.get(f["type"], 0) + 1
            continue
        feats_by_locus.setdefault(f["locus_id"], []).append({
            "type": f["type"], "geneId": f["gene_id"], "strand": f["strand"],
            "startInWindow": to_int(f, "start_in_window", where), "endInWindow": to_int(f, "end_in_window", where),
            "genomeStart": to_int(f, "genome_start", where), "genomeEnd": to_int(f, "genome_end", where)})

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
        geo, reason = geometry(s, len(w["sequence"]))
        if lid not in loci:
            first_row[lid] = s
            loci[lid] = {
                "locusId": lid, "chrom": s["chrom"], "assembly": ASSEMBLY,
                "siteStart": to_int(s, "site_start", eid), "siteEnd": to_int(s, "site_end", eid),
                "windowStart": w["start"], "windowEnd": w["end"],
                "sequence": w["sequence"], "targetStartInSeq": w["target_start"],
                "targetLength": w["target_length"],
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
            try:
                loci[lid]["variantsByPopulation"][pop] = parse_variants(vfield, w["start"], w["end"])
            except ValueError as e:
                raise ValueError(f"Locus {lid}, population {pop}: {e}") from None
        entries.append({
            "entryId": eid, "label": label(s), "population": pop, "line": s["line"],
            "locusId": lid, "locusFile": locus_file(lid), "parentOther": s["parent_other"],
            "parentHeg4": s["parent_heg4"], "donorParents": [p for p in s["donor_parents"].split(";") if p],
            "siteSource": s["site_source"]})
        answers[eid] = {c: s[c] for c in ANSWER_COLS}

    entries.sort(key=lambda e: (e["population"], e["line"], e["locusId"]))

    def dump(o) -> str:
        return json.dumps(o, indent=1, sort_keys=True) + "\n"

    def dump_compact(o) -> str:
        # Region files: one gene per line keeps them small but diffable.
        head = {k: v for k, v in o.items() if k != "genes"}
        genes = ",\n".join(" " + json.dumps(g, sort_keys=True, separators=(",", ":")) for g in o["genes"])
        body = json.dumps(head, sort_keys=True, separators=(",", ":"))[:-1]
        return body + (',"genes":[\n' + genes + "\n]}\n" if genes else ',"genes":[]}\n')

    public[Path("index.json")] = dump({"assembly": ASSEMBLY, "entries": entries})
    for lid, rec in sorted(loci.items()):
        public[Path("loci") / locus_file(lid)] = dump(rec)
    regions = build_regions(args.gff, args.fai, {lid: (r["chrom"], r["siteStart"], r["siteEnd"])
                                                 for lid, r in loci.items()})
    for lid, rec in sorted(regions.items()):
        public[Path("regions") / locus_file(lid)] = dump_compact(rec)
    public[Path("mping.json")] = dump({"name": "mPing", "length": MPING_LEN, "sequence": mping})
    public[Path("manifest.json")] = dump({
        "assembly": ASSEMBLY, "dataVersion": "v1",
        "inputs": {p.name: sha256(p) for p in (args.sites, args.windows, args.features, args.mping, args.gff,
                                                args.fai)}})
    private[Path("answer_key.json")] = dump({"entries": answers, "traces": traces})
    n_unsupported = sum(1 for r in loci.values() if r["geometry"] == "unsupported")
    n_partial = sum(v["partial"] for r in loci.values() for vs in r["variantsByPopulation"].values() for v in vs)
    n_unused_feats = sum(len(v) for k, v in feats_by_locus.items() if k not in loci)
    n_no_eid = sum(1 for t in traces if not t["entry_id"].strip())
    n_bad_eid = sum(1 for t in traces if t["entry_id"].strip() and t["entry_id"] not in answers)
    log(f"{len(entries)} entries, {len(loci)} loci ({n_unsupported} unsupported)")
    log(f"parental variants: {n_partial} partial (REF span not fully inside window)")
    log(f"features: {len(features)} rows, {n_unused_feats} feature rows for loci not in sites")
    log(f"features: {sum(dropped_types.values())} derived feature rows dropped "
        f"({', '.join(f'{t}={n}' for t, n in sorted(dropped_types.items())) or 'none'})")
    n_genes = [len(r["genes"]) for r in regions.values()]
    log(f"regions: {len(regions)} loci, {sum(n_genes)} gene placements, "
        f"{sum(1 for n in n_genes if n == 0)} regions without genes (flank {REGION_FLANK} bp)")
    log(f"traces: {len(traces)} rows, {len(traces) - n_no_eid - n_bad_eid} linked to a site, "
        f"{n_no_eid} without entry_id, {n_bad_eid} with entry_id not in sites")
    return public, private


def stale_files(outputs: dict[Path, str], root: Path) -> list[Path]:
    """*.json files under root that this run does not produce."""
    if not root.is_dir():
        return []
    return sorted(p.relative_to(root) for p in root.rglob("*.json") if p.relative_to(root) not in outputs)


def check_overwrite(outputs: dict[Path, str], root: Path, force: bool) -> None:
    changed = [p for p, txt in outputs.items()
               if (root / p).exists() and (root / p).read_text(encoding="utf-8") != txt]
    stale = stale_files(outputs, root)
    if (changed or stale) and not force:
        msg = [f"ERROR: existing outputs in {root} would change; rerun with --force to overwrite."]
        if changed:
            msg.append(f"  {len(changed)} differ (e.g. {changed[0]})")
        if stale:
            msg.append(f"  {len(stale)} stale file(s) not produced by this run: "
                       f"{', '.join(map(str, stale[:5]))}{' ...' if len(stale) > 5 else ''}")
        sys.exit("\n".join(msg))


def write_all(outputs: dict[Path, str], root: Path) -> None:
    n_written = 0
    for p, txt in outputs.items():
        dest = root / p
        if dest.exists() and dest.read_text(encoding="utf-8") == txt:
            continue
        dest.parent.mkdir(parents=True, exist_ok=True)
        tmp = dest.with_suffix(dest.suffix + ".tmp")
        tmp.write_text(txt, encoding="utf-8")
        tmp.replace(dest)
        n_written += 1
    stale = stale_files(outputs, root)
    for p in stale:
        (root / p).unlink()
        log(f"removed stale output {root / p}")
    log(f"{root}: {n_written} written, {len(outputs) - n_written} unchanged, {len(stale)} removed")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ex = Path("input/excision_data")
    ap.add_argument("--sites", type=Path, default=ex / "excision_app_sites_v1.tsv")
    ap.add_argument("--windows", type=Path, default=ex / "excision_app_windows_v1.fa")
    ap.add_argument("--features", type=Path, default=ex / "excision_app_window_features_v1.tsv")
    ap.add_argument("--traces", type=Path, default=ex / "sanger_traces_v1.tsv")
    ap.add_argument("--mping", type=Path, default=Path("reference/mping.fa"))
    ref = Path("input/ref_data")
    ap.add_argument("--gff", type=Path, default=ref / "MSU_r7_annotations.sorted.addintrons.gene_windows.intergenic.gff3")
    ap.add_argument("--fai", type=Path, default=ref / "MSU_r7.fa.fai")
    ap.add_argument("--public-out", type=Path, default=Path("public/data"))
    ap.add_argument("--private-out", type=Path, default=Path("private"))
    ap.add_argument("--force", action="store_true", help="overwrite existing outputs that differ")
    args = ap.parse_args()
    ins = (args.sites, args.windows, args.features, args.traces, args.mping, args.gff, args.fai)
    for p in ins:
        if not p.is_file():
            sys.exit(f"ERROR: Missing input: {p}")
    log(f"inputs: {', '.join(map(str, ins))}")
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
