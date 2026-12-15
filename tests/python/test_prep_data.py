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
             "footprintSignature", "footprintStatus", "callStatus", "analysisFlag", "dropdownLabel",
             # Where the site sits relative to genes is for students to work out from the gene features.
             "site_feature_class", "site_genes", "siteFeatureClass", "siteGenes"}
# Values that must never appear anywhere in public JSON text.
FORBIDDEN_TEXT = ["Alice", "108_D_3", "excised_clean", "excised_mixed", "Perfect", "SECRETFLAG",
                  "| perfect |", "| high", "tracebad", "intergenic", "kb_upstream", "kb_downstream"]
GENE_MODEL_TYPES = {"gene", "mRNA", "exon", "CDS", "five_prime_UTR", "three_prime_UTR", "intron"}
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


# Chromosome lengths: Chr1 is short so the region around Chr1:111-113 is clipped at both ends ([1, 10050]).
FAI = "Chr1\t10050\t6\t50\t51\nChr2\t50000\t20000\t50\t51\nChr3\t50000\t80000\t50\t51\n"


def gff_line(chrom, source, typ, start, end, strand, attrs):
    return "\t".join([chrom, source, typ, str(start), str(end), ".", strand, ".", attrs])


# Tiny MSU-style GFF (children may precede their gene line, as in the sorted real file).
GFF = "\n".join([
    "##gff-version 3",
    "##sequence-region Chr1 1 10050",
    # Derived pipeline windows: never public.
    gff_line("Chr1", "final_annotation_pipeline", "1kb_upstream", 4000, 4999, "+",
             "ID=G1:1kb_upstream:0;gene_id=LOC_G1;window_role=upstream;window_bin=1"),
    gff_line("Chr1", "final_annotation_pipeline", "intergenic", 1, 3999, ".", "ID=intergenic:1"),
    # LOC_G1 (+): two isoforms; children listed before the gene line.
    gff_line("Chr1", "MSU_osa1r7", "five_prime_UTR", 5000, 5099, "+", "ID=G1.1.utr5;Parent=LOC_G1.1"),
    gff_line("Chr1", "MSU_osa1r7", "exon", 5000, 5200, "+", "ID=G1.1.exon.1;Parent=LOC_G1.1"),
    gff_line("Chr1", "MSU_osa1r7", "exon", 5000, 5900, "+", "ID=G1.2.exon.1;Parent=LOC_G1.2"),
    gff_line("Chr1", "MSU_osa1r7", "gene", 5000, 6000, "+", "ID=LOC_G1;Name=LOC_G1;Note=expressed%20protein"),
    gff_line("Chr1", "MSU_osa1r7", "mRNA", 5000, 6000, "+", "ID=LOC_G1.1;Parent=LOC_G1;Name=LOC_G1.1"),
    gff_line("Chr1", "MSU_osa1r7", "mRNA", 5000, 5900, "+", "ID=LOC_G1.2;Parent=LOC_G1;Name=LOC_G1.2"),
    gff_line("Chr1", "MSU_osa1r7", "CDS", 5100, 5200, "+", "ID=G1.1.cds.1;Parent=LOC_G1.1"),
    gff_line("Chr1", "MSU_osa1r7", "CDS", 5100, 5900, "+", "ID=G1.2.cds.1;Parent=LOC_G1.2"),
    gff_line("Chr1", ".", "intron", 5201, 5499, "+", "Parent=LOC_G1.1"),
    gff_line("Chr1", "MSU_osa1r7", "CDS", 5500, 5800, "+", "ID=G1.1.cds.2;Parent=LOC_G1.1"),
    gff_line("Chr1", "MSU_osa1r7", "exon", 5500, 6000, "+", "ID=G1.1.exon.2;Parent=LOC_G1.1"),
    gff_line("Chr1", "MSU_osa1r7", "three_prime_UTR", 5801, 6000, "+", "ID=G1.1.utr3;Parent=LOC_G1.1"),
    gff_line("Chr1", "final_annotation_pipeline", "1kb_downstream", 6001, 7000, "+",
             "ID=G1:1kb_downstream:1;gene_id=LOC_G1;window_role=downstream;window_bin=1"),
    # LOC_G2 (-): starts inside the region, ends past the chromosome end used for clipping -> kept whole.
    gff_line("Chr1", "MSU_osa1r7", "gene", 10040, 12000, "-", "ID=LOC_G2;Name=LOC_G2"),
    gff_line("Chr1", "MSU_osa1r7", "mRNA", 10040, 12000, "-", "ID=LOC_G2.1;Parent=LOC_G2"),
    gff_line("Chr1", "MSU_osa1r7", "exon", 10040, 12000, "-", "ID=G2.exon;Parent=LOC_G2.1"),
    gff_line("Chr1", "MSU_osa1r7", "CDS", 10040, 12000, "-", "ID=G2.cds;Parent=LOC_G2.1"),
    # Chr3 region is [1, 10319]: LOC_G3 touches the last base (kept), LOC_G4 starts one past it (dropped).
    gff_line("Chr3", "MSU_osa1r7", "gene", 10319, 10400, "-", "ID=LOC_G3;Name=LOC_G3"),
    gff_line("Chr3", "MSU_osa1r7", "mRNA", 10319, 10400, "-", "ID=LOC_G3.1;Parent=LOC_G3"),
    gff_line("Chr3", "MSU_osa1r7", "exon", 10319, 10400, "-", "ID=G3.exon;Parent=LOC_G3.1"),
    gff_line("Chr3", "MSU_osa1r7", "gene", 10320, 10500, "+", "ID=LOC_G4;Name=LOC_G4"),
    gff_line("Chr3", "MSU_osa1r7", "mRNA", 10320, 10500, "+", "ID=LOC_G4.1;Parent=LOC_G4"),
    gff_line("Chr3", "MSU_osa1r7", "exon", 10320, 10500, "+", "ID=G4.exon;Parent=LOC_G4.1"),
    # A chromosome with no loci.
    gff_line("Chr9", "MSU_osa1r7", "gene", 1, 500, "+", "ID=LOC_G9;Name=LOC_G9"),
]) + "\n"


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
        "Chr2:214-643\tCDS\tLOC_Os02g00010\t+\t1\t456\t150\t900\n"
        # Derived pipeline classes: they give away the answer to "where is the site relative to genes?".
        "Chr2:214-643\t1kb_upstream\tLOC_Os02g00020\t-\t300\t456\t500\t1500\n"
        "Chr1:111-113\tintergenic\t\t.\t1\t23\t101\t123\n"
        "Chr1:111-113\t5kb_downstream\tLOC_Os01g00010\t+\t1\t23\t90\t5000\n")
    (d / "traces.tsv").write_text("trace_path\tline\tstudent\tsheet_notes\texpected_status\tentry_id\n"
                                  "x/RIL1_F.ab1\tRIL1\tAlice\ttracebad\texcised_clean\tPop1|RIL1|Chr1:111-113\n")
    (d / "mping.fa").write_text(f">mPing\n{MPING}\n")
    (d / "genome.fa.fai").write_text(FAI)
    (d / "genes.gff3").write_text(GFF)
    return d, tmp_path / "out"


def run(d, out, *extra):
    return subprocess.run(
        [sys.executable, str(SCRIPT), "--sites", d / "sites.tsv", "--windows", d / "windows.fa",
         "--features", d / "features.tsv", "--traces", d / "traces.tsv", "--mping", d / "mping.fa",
         "--gff", d / "genes.gff3", "--fai", d / "genome.fa.fai",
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
    assert len(files) == 9   # index, manifest, mping, 3 loci, 3 regions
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
    assert e["Pop1|RIL1|Chr1:111-113"]["label"] == "RIL1 | Chr1:111"
    assert e["Pop1|RIL2|Chr2:214-643"]["label"] == "RIL2 | Chr2:214"
    assert e["Pop1|RIL2|Chr2:214-643"]["donorParents"] == ["NB", "HEG4"]
    assert e["Pop2|G_1|Chr1:111-113"]["siteSource"] == "adjacent_pair"
    assert e["Pop1|RIL1|Chr1:111-113"]["locusFile"] == "Chr1_111-113.json"
    assert idx["assembly"] == "MSU7"


def test_public_index_hides_site_gene_context(inputs):
    d, out = inputs
    assert run(d, out).returncode == 0
    idx = json.loads((out / "public" / "index.json").read_text())
    for e in idx["entries"]:
        assert "siteFeatureClass" not in e and "siteGenes" not in e, e
        assert e["label"].count("|") == 1, e["label"]
        for cls in ("intergenic", "CDS", "intron", "UTR", "kb_"):
            assert cls not in e["label"], e["label"]


def test_locus_features_keep_only_gene_model_types(inputs):
    d, out = inputs
    r = run(d, out)
    assert r.returncode == 0, r.stderr
    loci = out / "public" / "loci"
    ref = json.loads((loci / "Chr2_214-643.json").read_text())
    assert [f["type"] for f in ref["features"]] == ["CDS"]
    assert json.loads((loci / "Chr1_111-113.json").read_text())["features"] == []
    for f in loci.glob("*.json"):
        assert {x["type"] for x in json.loads(f.read_text())["features"]} <= GENE_MODEL_TYPES, f
    assert "3 derived feature rows dropped" in r.stdout


def test_answer_key_keeps_site_gene_context(inputs):
    d, out = inputs
    assert run(d, out).returncode == 0
    key = json.loads((out / "private" / "answer_key.json").read_text())["entries"]
    assert key["Pop1|RIL1|Chr1:111-113"]["site_feature_class"] == "intergenic"
    assert key["Pop1|RIL1|Chr1:111-113"]["site_genes"] == ""
    assert key["Pop1|RIL2|Chr2:214-643"]["site_feature_class"] == "CDS"
    assert key["Pop1|RIL2|Chr2:214-643"]["site_genes"] == "LOC_Os02g00010"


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
            {"pos": 105, "ref": "C", "alts": ["T"], "parents": ["HEG4"], "partial": False},
            {"pos": 106, "ref": "CC", "alts": ["*", "C"], "parents": ["NB", "HEG4"], "partial": False},
        ],
        "Pop2": [
            {"pos": 105, "ref": "C", "alts": ["T"], "parents": ["HEG4", "EG4"], "partial": False},
            {"pos": 120, "ref": "G", "alts": ["A"], "parents": ["A123"], "partial": False},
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
    good = (out / "public" / "index.json").read_text(encoding="utf-8")
    r2 = run(d, out)
    assert r2.returncode == 0 and "public: 0 written" in r2.stdout and "private: 0 written" in r2.stdout
    (out / "public" / "index.json").write_text("{}")
    r3 = run(d, out)
    assert r3.returncode != 0 and "--force" in r3.stderr
    assert (out / "public" / "index.json").read_text() == "{}"
    assert run(d, out, "--force").returncode == 0
    assert (out / "public" / "index.json").read_text(encoding="utf-8") == good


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


def test_stale_output_files_are_refused_then_removed_with_force(inputs):
    d, out = inputs
    assert run(d, out).returncode == 0
    stray = out / "public" / "loci" / "Chr99_1-3.json"
    stray.write_text("{}")
    r = run(d, out)
    assert r.returncode != 0 and "--force" in r.stderr and "Chr99_1-3.json" in r.stderr
    assert stray.exists()
    r2 = run(d, out, "--force")
    assert r2.returncode == 0, r2.stderr
    assert not stray.exists()
    assert "1 removed" in r2.stdout


def test_stale_private_file_is_refused(inputs):
    d, out = inputs
    assert run(d, out).returncode == 0
    (out / "private" / "old_key.json").write_text("{}")
    r = run(d, out)
    assert r.returncode != 0 and "old_key.json" in r.stderr


def replace_in(path, old, new):
    text = path.read_text(encoding="utf-8")
    assert old in text
    path.write_text(text.replace(old, new, 1), encoding="utf-8")


def test_unparseable_fasta_header_fails(inputs):
    d, out = inputs
    replace_in(d / "windows.fa", ">Chr1:111-113 Chr1:101-123 MSU7 target_in_seq=11+3", ">Chr1:111-113 junk")
    r = run(d, out)
    assert r.returncode != 0 and "header" in r.stderr and "Traceback" not in r.stderr


def test_duplicate_fasta_record_fails(inputs):
    d, out = inputs
    with (d / "windows.fa").open("a", encoding="utf-8") as fh:
        fh.write(">Chr1:111-113 Chr1:101-123 MSU7 target_in_seq=11+3 site_source=nonreference\n" + "A" * 23 + "\n")
    r = run(d, out)
    assert r.returncode != 0 and "Duplicate" in r.stderr and "Chr1:111-113" in r.stderr


def test_non_msu7_assembly_fails(inputs):
    d, out = inputs
    replace_in(d / "windows.fa", "Chr1:101-123 MSU7", "Chr1:101-123 IRGSP1")
    r = run(d, out)
    assert r.returncode != 0 and "assembly" in r.stderr and "IRGSP1" in r.stderr


def test_duplicate_entry_id_fails(inputs):
    d, out = inputs
    rows = base_rows()
    write_sites(d, rows + [rows[0]])
    r = run(d, out)
    assert r.returncode != 0 and "Duplicate entry_id" in r.stderr


def test_within_locus_geometry_disagreement_fails(inputs):
    d, out = inputs
    rows = base_rows()
    rows.append(row(entry_id="Pop3|B_1|Chr1:111-113", population="Pop3", line="B_1", parent_other="A119",
                    parent_heg4="HEG4", donor_parents="HEG4", **{**CHR1, "site_source": "reference_genome"}))
    write_sites(d, rows)
    r = run(d, out)
    assert r.returncode != 0 and "geometry" in r.stderr and "Chr1:111-113" in r.stderr


def test_unparseable_variant_fails(inputs):
    d, out = inputs
    replace_in(d / "sites.tsv", "105:C>T[HEG4];106", "105:C-T[HEG4];106")
    r = run(d, out)
    assert r.returncode != 0 and "variant" in r.stderr and "105:C-T[HEG4]" in r.stderr


def drop_column(path, col):
    lines = path.read_text(encoding="utf-8").splitlines()
    i = lines[0].split("\t").index(col)
    path.write_text("\n".join("\t".join(c for j, c in enumerate(l.split("\t")) if j != i) for l in lines) + "\n",
                    encoding="utf-8")


@pytest.mark.parametrize("fname,col", [("sites.tsv", "site_genes"), ("sites.tsv", "kmer_validation"),
                                       ("features.tsv", "strand"), ("traces.tsv", "entry_id")])
def test_missing_input_column_fails_cleanly(inputs, fname, col):
    d, out = inputs
    drop_column(d / fname, col)
    r = run(d, out)
    assert r.returncode != 0 and "Traceback" not in r.stderr, r.stderr
    assert fname in r.stderr and col in r.stderr and "missing" in r.stderr.lower()


def test_non_integer_field_names_entry_and_column(inputs):
    d, out = inputs
    replace_in(d / "sites.tsv", "\t111\t113\t", "\tabc\t113\t")
    r = run(d, out)
    assert r.returncode != 0 and "Traceback" not in r.stderr, r.stderr
    assert "site_start" in r.stderr and "Pop1|RIL1|Chr1:111-113" in r.stderr


def test_non_integer_feature_field_fails_cleanly(inputs):
    d, out = inputs
    replace_in(d / "features.tsv", "\t150\t900", "\tx150\t900")
    r = run(d, out)
    assert r.returncode != 0 and "Traceback" not in r.stderr and "genome_start" in r.stderr


def test_partial_variants_flagged(inputs):
    d, out = inputs
    # window is 101-123: REF 99-101 starts before it; REF 123-124 runs past it; REF 121-123 is inside.
    replace_in(d / "sites.tsv", "105:C>T[HEG4/EG4];120:G>A[A123]",
               "99:CCC>C[A123];105:C>T[HEG4/EG4];121:GGG>G[A123];123:GA>G[A123]")
    r = run(d, out)
    assert r.returncode == 0, r.stderr
    v = json.loads((out / "public" / "loci" / "Chr1_111-113.json").read_text())["variantsByPopulation"]["Pop2"]
    assert [(x["pos"], x["partial"]) for x in v] == [(99, True), (105, False), (121, False), (123, True)]
    assert "2 partial" in r.stdout


def test_unused_features_and_unmatched_traces_are_logged(inputs):
    d, out = inputs
    with (d / "features.tsv").open("a", encoding="utf-8") as fh:
        fh.write("Chr9:1-3\tgene\tLOC_X\t+\t1\t10\t1\t10\n")
    with (d / "traces.tsv").open("a", encoding="utf-8") as fh:
        fh.write("x/B.ab1\tB\tBob\t\t\tPop9|B|Chr9:1-3\n")
        fh.write("x/C.ab1\tC\tCarl\t\t\t\n")
    r = run(d, out)
    assert r.returncode == 0, r.stderr
    assert "1 feature rows for loci not in sites" in r.stdout
    assert "1 with entry_id not in sites" in r.stdout and "1 without entry_id" in r.stdout


def region(out, stem):
    return json.loads((out / "public" / "regions" / f"{stem}.json").read_text())


def test_region_files_written_for_every_locus(inputs):
    d, out = inputs
    r = run(d, out)
    assert r.returncode == 0, r.stderr
    names = sorted(p.name for p in (out / "public" / "regions").glob("*.json"))
    assert names == ["Chr1_111-113.json", "Chr2_214-643.json", "Chr3_311-319.json"]
    assert "regions: 3 loci" in r.stdout


def test_region_clipped_to_chromosome_and_site_recorded(inputs):
    d, out = inputs
    assert run(d, out).returncode == 0
    r1 = region(out, "Chr1_111-113")
    assert (r1["locusId"], r1["chrom"], r1["assembly"]) == ("Chr1:111-113", "Chr1", "MSU7")
    assert (r1["regionStart"], r1["regionEnd"]) == (1, 10050)   # 111-10000 and 113+10000 both clipped
    assert r1["site"] == {"start": 111, "end": 113}
    r2 = region(out, "Chr2_214-643")
    assert (r2["regionStart"], r2["regionEnd"]) == (1, 10643)
    assert r2["site"] == {"start": 214, "end": 643}   # reference site: element span


def test_region_genes_overlap_strand_and_whole_extent(inputs):
    d, out = inputs
    assert run(d, out).returncode == 0
    genes = region(out, "Chr1_111-113")["genes"]
    assert [(g["id"], g["strand"], g["start"], g["end"]) for g in genes] == [
        ("LOC_G1", "+", 5000, 6000), ("LOC_G2", "-", 10040, 12000)]   # LOC_G2 kept whole past regionEnd
    assert genes[1]["transcripts"] == [{"id": "LOC_G2.1", "start": 10040, "end": 12000, "exons": [[10040, 12000]],
                                        "cds": [[10040, 12000]], "fivePrimeUtr": [], "threePrimeUtr": [],
                                        "introns": []}]
    g3 = region(out, "Chr3_311-319")["genes"]
    assert [g["id"] for g in g3] == ["LOC_G3"]   # touches regionEnd (inclusive); LOC_G4 starts one past it


def test_region_children_linked_to_their_transcript(inputs):
    d, out = inputs
    assert run(d, out).returncode == 0
    g1 = region(out, "Chr1_111-113")["genes"][0]
    assert g1["transcripts"] == [
        {"id": "LOC_G1.1", "start": 5000, "end": 6000, "exons": [[5000, 5200], [5500, 6000]],
         "cds": [[5100, 5200], [5500, 5800]], "fivePrimeUtr": [[5000, 5099]], "threePrimeUtr": [[5801, 6000]],
         "introns": [[5201, 5499]]},
        {"id": "LOC_G1.2", "start": 5000, "end": 5900, "exons": [[5000, 5900]], "cds": [[5100, 5900]],
         "fivePrimeUtr": [], "threePrimeUtr": [], "introns": []},
    ]


def test_region_without_genes_is_still_written(inputs):
    d, out = inputs
    assert run(d, out).returncode == 0
    assert region(out, "Chr2_214-643")["genes"] == []


def test_region_excludes_derived_types_and_extra_attributes(inputs):
    d, out = inputs
    assert run(d, out).returncode == 0
    for f in (out / "public" / "regions").glob("*.json"):
        text = f.read_text()
        for bad in ("intergenic", "kb_upstream", "kb_downstream", "window_", "Note", "expressed"):
            assert bad not in text, (f, bad)


def test_region_output_is_deterministic(inputs, tmp_path):
    d, out = inputs
    assert run(d, out).returncode == 0
    # Shuffle the GFF body (headers first): output must not depend on row order.
    lines = GFF.splitlines()
    body = [l for l in lines if not l.startswith("#")]
    (d / "genes.gff3").write_text("\n".join([*lines[:2], *reversed(body)]) + "\n")
    out2 = tmp_path / "out2"
    assert run(d, out2).returncode == 0
    for f in sorted((out / "public" / "regions").glob("*.json")):
        assert f.read_text() == (out2 / "public" / "regions" / f.name).read_text(), f.name


def test_region_chrom_missing_from_fai_fails(inputs):
    d, out = inputs
    (d / "genome.fa.fai").write_text(FAI.replace("Chr3\t", "Chr30\t"))
    r = run(d, out)
    assert r.returncode != 0 and "Traceback" not in r.stderr and "Chr3" in r.stderr and "fai" in r.stderr


def test_missing_gff_input_fails(inputs):
    d, out = inputs
    (d / "genes.gff3").unlink()
    r = run(d, out)
    assert r.returncode != 0 and "Missing input" in r.stderr and "genes.gff3" in r.stderr


def test_stale_region_file_is_refused(inputs):
    d, out = inputs
    assert run(d, out).returncode == 0
    (out / "public" / "regions" / "Chr99_1-3.json").write_text("{}")
    r = run(d, out)
    assert r.returncode != 0 and "Chr99_1-3.json" in r.stderr


@pytest.mark.parametrize("old, new, what", [
    ("ID=LOC_G1;Name=LOC_G1;Note=expressed%20protein", "Name=LOC_G1;Note=expressed%20protein", "ID"),
    ("ID=LOC_G1.2;Parent=LOC_G1;Name=LOC_G1.2", "ID=LOC_G1.2;Name=LOC_G1.2", "Parent"),
    ("ID=LOC_G1.2;Parent=LOC_G1;Name=LOC_G1.2", "Parent=LOC_G1;Name=LOC_G1.2", "ID"),
    ("ID=G1.1.cds.1;Parent=LOC_G1.1", "ID=G1.1.cds.1", "Parent"),
])
def test_gff_missing_id_or_parent_is_a_clean_error_with_line_number(inputs, old, new, what):
    d, out = inputs
    gff = d / "genes.gff3"
    line_no = next(i for i, l in enumerate(gff.read_text().splitlines(), start=1) if old in l)
    replace_in(gff, old, new)
    r = run(d, out)
    assert r.returncode != 0
    assert f"line {line_no}" in r.stderr and f"no {what}" in r.stderr, r.stderr
    assert "Traceback" not in r.stderr
