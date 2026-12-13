import json
import subprocess
import sys
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parents[2] / "scripts" / "prep_data.py"
# Keys that must never appear anywhere in public JSON. dropdown_label is included because the input
# label embeds the footprint and quality ("line | chrom:pos | footprint | feature | quality").
FORBIDDEN = {"footprint_signature", "footprint_status", "call_status", "quality", "support_reads",
             "insertion_reads", "kmer_validation", "analysis_flag", "footprint_net_indel_bp",
             "expected_excised_bp", "student", "sheet_notes", "dropdown_label", "in_cohort",
             "lines_excised_at_locus", "expected_status",
             "footprintSignature", "footprintStatus", "callStatus", "analysisFlag", "dropdownLabel"}
# Values that must never appear anywhere in public JSON text.
FORBIDDEN_TEXT = ["Alice", "108_D_3", "excised_clean", "excised_mixed", "Perfect", "SECRETFLAG",
                  "| perfect |", "| high", "tracebad"]
SITE_COLS = ["entry_id", "dropdown_label", "population", "line", "parent_other", "parent_heg4", "analysis_flag",
             "locus_id", "in_cohort", "donor_parents", "site_source", "chrom", "site_start", "site_end",
             "call_status", "quality", "support_reads", "insertion_reads", "footprint_status",
             "footprint_signature", "footprint_net_indel_bp", "kmer_validation", "lines_excised_at_locus",
             "window_start", "window_end", "window_length", "target_start_in_seq", "target_length",
             "expected_excised_bp", "expected_inserted_bp", "n_parent_variants_in_window",
             "parent_variants_in_window", "site_feature_class", "site_feature_types", "site_genes"]
MPING = "GGCCAGTCACAATGG" + "A" * 400 + "CCATTGTGACTGGCC"   # 430 bp, fake interior

CHR1 = dict(locus_id="Chr1:111-113", site_source="nonreference", chrom="Chr1", site_start=111, site_end=113,
            window_start=101, window_end=123, window_length=23, target_start_in_seq=11, target_length=3,
            expected_inserted_bp=456, site_feature_class="intergenic", site_genes="")


def row(**kw):
    base = {c: "" for c in SITE_COLS}
    base.update(kw)
    return "\t".join(str(base[c]) for c in SITE_COLS)


def write_sites(d, rows):
    (d / "sites.tsv").write_text("\n".join(["\t".join(SITE_COLS), *rows]) + "\n")


def base_rows():
    return [
        row(entry_id="Pop1|RIL1|Chr1:111-113", dropdown_label="RIL1 | Chr1:111 | perfect | intergenic | high",
            population="Pop1", line="RIL1", parent_other="NB", parent_heg4="HEG4", analysis_flag="SECRETFLAG",
            in_cohort="True", donor_parents="HEG4", call_status="excised_clean", quality="high",
            footprint_status="footprint", footprint_signature="108_D_3", footprint_net_indel_bp=-3,
            parent_variants_in_window="105:C>T[HEG4];106:CC>*,C[NB/HEG4]", **CHR1),
        # Same locus, other population: the parental-variant list is population specific in the real data.
        row(entry_id="Pop2|G_1|Chr1:111-113", population="Pop2", line="G_1", parent_other="A123",
            parent_heg4="HEG4", donor_parents="HEG4", call_status="excised_mixed",
            parent_variants_in_window="105:C>T[HEG4/EG4];120:G>A[A123]",
            **{**CHR1, "site_source": "adjacent_pair"}),
        row(entry_id="Pop1|RIL2|Chr2:214-643", population="Pop1", line="RIL2", parent_other="NB",
            parent_heg4="HEG4", locus_id="Chr2:214-643", donor_parents="NB;HEG4", site_source="reference_genome",
            chrom="Chr2", site_start=214, site_end=643, call_status="excised_clean", footprint_signature="Perfect",
            window_start=201, window_end=656, window_length=456, target_start_in_seq=14, target_length=430,
            expected_inserted_bp=456, site_feature_class="CDS", site_genes="LOC_Os02g00010"),
        row(entry_id="Pop1|RIL3|Chr3:311-319", population="Pop1", line="RIL3", parent_other="NB",
            parent_heg4="HEG4", locus_id="Chr3:311-319", donor_parents="HEG4", site_source="nonreference",
            chrom="Chr3", site_start=311, site_end=319, window_start=301, window_end=329, window_length=29,
            target_start_in_seq=11, target_length=9, expected_inserted_bp=462),
    ]


@pytest.fixture
def inputs(tmp_path):
    nonref_seq = "C" * 10 + "TAA" + "G" * 10                      # window 23 bp, TSD at 11..13
    ref_seq = "C" * 10 + "TAA" + MPING + "TAA" + "G" * 10          # window 456 bp, element at 14..443
    d = tmp_path / "in"
    d.mkdir()
    write_sites(d, base_rows())
    (d / "windows.fa").write_text(
        f">Chr1:111-113 Chr1:101-123 MSU7 target_in_seq=11+3 site_source=nonreference\n{nonref_seq}\n"
        f">Chr2:214-643 Chr2:201-656 MSU7 target_in_seq=14+430 site_source=reference_genome\n{ref_seq}\n"
        f">Chr3:311-319 Chr3:301-329 MSU7 target_in_seq=11+9 site_source=nonreference\n{'A' * 29}\n")
    (d / "features.tsv").write_text(
        "locus_id\ttype\tgene_id\tstrand\tstart_in_window\tend_in_window\tgenome_start\tgenome_end\n"
        "Chr2:214-643\tCDS\tLOC_Os02g00010\t+\t1\t456\t150\t900\n")
    (d / "traces.tsv").write_text("trace_path\tline\tstudent\tsheet_notes\texpected_status\tentry_id\n"
                                  "x/RIL1_F.ab1\tRIL1\tAlice\ttracebad\texcised_clean\tPop1|RIL1|Chr1:111-113\n")
    (d / "mping.fa").write_text(f">mPing\n{MPING}\n")
    return d, tmp_path / "out"


def run(d, out, *extra):
    return subprocess.run(
        [sys.executable, str(SCRIPT), "--sites", d / "sites.tsv", "--windows", d / "windows.fa",
         "--features", d / "features.tsv", "--traces", d / "traces.tsv", "--mping", d / "mping.fa",
         "--public-out", out / "public", "--private-out", out / "private", *extra],
        capture_output=True, text=True)


def all_keys(obj):
    if isinstance(obj, dict):
        for k, v in obj.items():
            yield k
            yield from all_keys(v)
    elif isinstance(obj, list):
        for v in obj:
            yield from all_keys(v)


def test_public_output_has_no_answers(inputs):
    d, out = inputs
    r = run(d, out)
    assert r.returncode == 0, r.stderr
    files = list((out / "public").rglob("*.json"))
    assert len(files) == 6   # index, manifest, mping, 3 loci
    for f in files:
        text = f.read_text()
        assert not FORBIDDEN & set(all_keys(json.loads(text))), f
        for bad in FORBIDDEN_TEXT:
            assert bad not in text, (f, bad)
    assert not list((out / "public").rglob("*answer*"))


def test_index_labels_and_parents(inputs):
    d, out = inputs
    assert run(d, out).returncode == 0
    idx = json.loads((out / "public" / "index.json").read_text())
    e = {x["entryId"]: x for x in idx["entries"]}
    assert len(e) == 4
    assert e["Pop1|RIL1|Chr1:111-113"]["label"] == "RIL1 | Chr1:111 | intergenic"
    assert e["Pop1|RIL2|Chr2:214-643"]["donorParents"] == ["NB", "HEG4"]
    assert e["Pop2|G_1|Chr1:111-113"]["siteSource"] == "adjacent_pair"
    assert e["Pop1|RIL1|Chr1:111-113"]["locusFile"] == "Chr1_111-113.json"
    assert idx["assembly"] == "MSU7"


def test_geometry(inputs):
    d, out = inputs
    assert run(d, out).returncode == 0
    loci = out / "public" / "loci"
    assert json.loads((loci / "Chr1_111-113.json").read_text())["geometry"] == "empty_window"
    assert json.loads((loci / "Chr2_214-643.json").read_text())["geometry"] == "inserted_window"
    bad = json.loads((loci / "Chr3_311-319.json").read_text())
    assert bad["geometry"] == "unsupported" and "9 bp" in bad["unsupportedReason"]


def test_variants_parsed_per_population(inputs):
    d, out = inputs
    assert run(d, out).returncode == 0
    rec = json.loads((out / "public" / "loci" / "Chr1_111-113.json").read_text())
    assert "variants" not in rec
    assert rec["variantsByPopulation"] == {
        "Pop1": [
            {"pos": 105, "ref": "C", "alts": ["T"], "parents": ["HEG4"]},
            {"pos": 106, "ref": "CC", "alts": ["*", "C"], "parents": ["NB", "HEG4"]},
        ],
        "Pop2": [
            {"pos": 105, "ref": "C", "alts": ["T"], "parents": ["HEG4", "EG4"]},
            {"pos": 120, "ref": "G", "alts": ["A"], "parents": ["A123"]},
        ],
    }
    ref = json.loads((out / "public" / "loci" / "Chr2_214-643.json").read_text())
    assert ref["variantsByPopulation"] == {"Pop1": []}


def test_conflicting_variants_within_population_fail(inputs):
    d, out = inputs
    rows = base_rows()
    rows.append(row(entry_id="Pop1|RIL9|Chr1:111-113", population="Pop1", line="RIL9", parent_other="NB",
                    parent_heg4="HEG4", donor_parents="HEG4", parent_variants_in_window="", **CHR1))
    write_sites(d, rows)
    r = run(d, out)
    assert r.returncode != 0 and "Chr1:111-113" in r.stderr and "Pop1" in r.stderr


def test_conflicting_locus_geometry_fails(inputs):
    d, out = inputs
    rows = base_rows()
    rows.append(row(entry_id="Pop3|B_1|Chr1:111-113", population="Pop3", line="B_1", parent_other="A119",
                    parent_heg4="HEG4", donor_parents="HEG4", **{**CHR1, "site_end": 114}))
    write_sites(d, rows)
    r = run(d, out)
    assert r.returncode != 0 and "site_end" in r.stderr


def test_private_answer_key(inputs):
    d, out = inputs
    assert run(d, out).returncode == 0
    key = json.loads((out / "private" / "answer_key.json").read_text())
    assert key["entries"]["Pop1|RIL1|Chr1:111-113"]["footprint_signature"] == "108_D_3"
    assert key["entries"]["Pop1|RIL1|Chr1:111-113"]["analysis_flag"] == "SECRETFLAG"
    assert key["traces"][0]["student"] == "Alice"


def test_rerun_is_idempotent_and_refuses_silent_overwrite(inputs):
    d, out = inputs
    assert run(d, out).returncode == 0
    r2 = run(d, out)
    assert r2.returncode == 0 and "unchanged" in r2.stdout
    (out / "public" / "index.json").write_text("{}")
    r3 = run(d, out)
    assert r3.returncode != 0 and "--force" in r3.stderr
    assert run(d, out, "--force").returncode == 0


def test_window_length_mismatch_fails(inputs):
    d, out = inputs
    fa = (d / "windows.fa").read_text().replace("C" * 10 + "TAA" + "G" * 10, "C" * 9 + "TAA" + "G" * 10, 1)
    (d / "windows.fa").write_text(fa)
    r = run(d, out)
    assert r.returncode != 0 and "length" in r.stderr


def test_window_header_coordinate_mismatch_fails(inputs):
    d, out = inputs
    fa = (d / "windows.fa").read_text().replace("Chr1:101-123 MSU7 target_in_seq=11+3",
                                                "Chr1:102-124 MSU7 target_in_seq=11+3")
    (d / "windows.fa").write_text(fa)
    r = run(d, out)
    assert r.returncode != 0 and "Chr1:111-113" in r.stderr
