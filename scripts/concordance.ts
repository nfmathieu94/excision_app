// Private concordance run (plan Task 19): app classifier vs pipeline calls on the real Sanger traces.
//
//   pixi run concordance [-- --out results/concordance/<YYYY-MM-DD>] [--force]
//
// Writes <out>/{per_trace.tsv,summary.md} (git-ignored results/) and logs to stdout + logs/concordance.<timestamp>.log.
// Refuses to overwrite an existing output directory unless --force. Run from the repository (worktree) root.
// Core logic: scripts/lib/concordance.ts (shared with tests/private/concordance.test.ts).
import { appendFileSync, existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_SETTINGS } from "../src/core/settings";
import { confidentContradictions, loadConcordanceInputs, renderSummary, runConcordance, toTsv } from "./lib/concordance";

const pad = (n: number) => String(n).padStart(2, "0");
const now = new Date();
const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
const stamp = `${date}T${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;

function usage(code: number): never {
  console.log("Usage: tsx scripts/concordance.ts [--out DIR] [--force]\n  --out DIR  output directory (default results/concordance/<YYYY-MM-DD>)\n  --force    overwrite an existing output directory");
  process.exit(code);
}

let out = join("results", "concordance", date);
let force = false;
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  const a = argv[i]!;
  if (a === "--force") force = true;
  else if (a === "--out") { const v = argv[++i]; if (!v) usage(2); out = v; }
  else if (a === "--help" || a === "-h") usage(0);
  else { console.error(`ERROR: unknown argument ${a}`); usage(2); }
}

mkdirSync("logs", { recursive: true });
const logFile = join("logs", `concordance.${stamp}.log`);
const log = (msg: string) => { console.log(msg); appendFileSync(logFile, msg + "\n"); };

log(`concordance start ${now.toISOString()} (local ${now.toString()})`);
log(`cwd=${process.cwd()} out=${out} force=${force} log=${logFile}`);
if (existsSync(out) && !force) {
  log(`ERROR: output directory ${out} exists; pass --force to overwrite`);
  process.exit(1);
}
const inputs = loadConcordanceInputs();
if (!inputs) {
  log("ERROR: private/answer_key.json (or $MPING_ANSWER_KEY) or input/sanger_traces is missing");
  process.exit(1);
}
log(`answer key=${inputs.answerKeyPath} traces=${inputs.tracesDir}`);
log(`settings=${JSON.stringify(DEFAULT_SETTINGS)}`);

const t0 = performance.now();
const rows = runConcordance(inputs, DEFAULT_SETTINGS, (r, i, n) => {
  if ((i + 1) % 20 === 0 || i + 1 === n || r.error) log(`  ${i + 1}/${n} ${r.trace_path}: ${r.error || r.app_call}`);
});
const runtimeSec = (performance.now() - t0) / 1000;

mkdirSync(out, { recursive: true });
const writeAtomic = (p: string, s: string) => { writeFileSync(`${p}.tmp`, s); renameSync(`${p}.tmp`, p); };
writeAtomic(join(out, "per_trace.tsv"), toTsv(rows));
writeAtomic(join(out, "summary.md"), renderSummary(rows, { date, runtimeSec, settings: DEFAULT_SETTINGS, answerKeyPath: inputs.answerKeyPath }));

const contra = confidentContradictions(rows);
log(`traces=${rows.length} errors=${rows.filter((r) => r.error).length} inconclusive=${rows.filter((r) => r.app_call === "inconclusive").length}`);
log(`confident contradictions: high=${contra.filter((r) => r.pipeline_quality === "high").length} other=${contra.filter((r) => r.pipeline_quality !== "high").length}`);
log(`wrote ${join(out, "per_trace.tsv")} and ${join(out, "summary.md")} in ${runtimeSec.toFixed(1)} s`);
log(`concordance end ${new Date().toISOString()}`);
