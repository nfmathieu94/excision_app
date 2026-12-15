#!/usr/bin/env bash
# Download the pinned Biowasm files Aioli needs for MUSCLE 5.1.0 (plus the licence texts) into
# public/wasm/biowasm/, so the app never contacts biowasm.com at runtime.
#
# Files Aioli 3.2.4 requests (read from its embedded worker, node_modules/@biowasm/aioli/dist/aioli.mjs):
#   <urlPrefix>/<program>.js via importScripts, then whatever the Emscripten loader asks for via locateFile:
#   <program>.wasm only (neither base.js nor muscle.js preloads a .data file). A "-simd" build is requested only
#   for programs in Aioli's SIMD list (bowtie2, bwa, hmmer, minimap2, ssw), which does not include muscle.
#
# Usage (from the project root):  bash scripts/fetch_biowasm.sh            # download missing files, verify all
#                                  bash scripts/fetch_biowasm.sh --verify   # verify only, no network
# Idempotent: existing files are kept and checked against public/wasm/biowasm/SHA256SUMS. When SHA256SUMS is
# missing it is written from the downloads (first run); afterwards any mismatch is an error.
# Trust on first use: the first-run hashes are not checked against anything upstream (Biowasm publishes none);
# they are reviewed in the commit diff that adds SHA256SUMS, and every later run must reproduce them exactly.
set -euo pipefail

CDN="https://biowasm.com/cdn/v3"
OUTDIR="public/wasm/biowasm"
SUMS="${OUTDIR}/SHA256SUMS"
VERIFY_ONLY="false"
[[ "${1:-}" == "--verify" ]] && VERIFY_ONLY="true"

# Pinned sources: <path under OUTDIR> <URL>
# Licence texts are pinned to commits: MUSCLE tag 5.1.0, biowasm main at fetch time, Aioli tag v3.2.4.
FILES=(
  "base/1.0.0/base.js ${CDN}/base/1.0.0/base.js"
  "base/1.0.0/base.wasm ${CDN}/base/1.0.0/base.wasm"
  "muscle/5.1.0/muscle.js ${CDN}/muscle/5.1.0/muscle.js"
  "muscle/5.1.0/muscle.wasm ${CDN}/muscle/5.1.0/muscle.wasm"
  "licenses/MUSCLE-LICENSE.txt https://raw.githubusercontent.com/rcedgar/muscle/6c601163998616bb88991931e443c645858e162c/LICENSE"
  "licenses/BIOWASM-LICENSE.txt https://raw.githubusercontent.com/biowasm/biowasm/444e94bbe6f8a7adf1e210129e3fc1492936c443/LICENSE"
  "licenses/AIOLI-LICENSE.txt https://raw.githubusercontent.com/biowasm/aioli/582c5ae1db7623e8946cb2832a4938b58502adf4/LICENSE"
)

echo "[$(date '+%Y-%m-%d %H:%M:%S')] fetch_biowasm: outdir=${OUTDIR} verify_only=${VERIFY_ONLY}"

if [[ ! -f package.json || ! -d public ]]; then
  echo "ERROR: run from the project root (package.json and public/ not found)." >&2
  exit 1
fi

if command -v sha256sum >/dev/null 2>&1; then
  sha() { sha256sum "$1" | awk '{print $1}'; }
elif command -v shasum >/dev/null 2>&1; then
  sha() { shasum -a 256 "$1" | awk '{print $1}'; }
else
  echo "ERROR: need sha256sum or shasum." >&2
  exit 1
fi
if [[ "${VERIFY_ONLY}" == "false" ]] && ! command -v curl >/dev/null 2>&1; then
  echo "ERROR: need curl." >&2
  exit 1
fi

mkdir -p "${OUTDIR}"

for item in "${FILES[@]}"; do
  rel="${item%% *}"
  url="${item#* }"
  dest="${OUTDIR}/${rel}"
  if [[ -f "${dest}" ]]; then
    echo "  have      ${rel}"
    continue
  fi
  if [[ "${VERIFY_ONLY}" == "true" ]]; then
    echo "ERROR: missing ${dest}" >&2
    exit 1
  fi
  mkdir -p "$(dirname "${dest}")"
  tmp="${dest}.part"
  echo "  download  ${url}"
  curl --fail --silent --show-error --location --retry 3 -o "${tmp}" "${url}"
  mv "${tmp}" "${dest}"
done

# Checksums: write once, verify always.
if [[ ! -f "${SUMS}" ]]; then
  if [[ "${VERIFY_ONLY}" == "true" ]]; then
    echo "ERROR: missing ${SUMS}" >&2
    exit 1
  fi
  tmp="${SUMS}.part"
  : > "${tmp}"
  for item in "${FILES[@]}"; do
    rel="${item%% *}"
    printf '%s  %s\n' "$(sha "${OUTDIR}/${rel}")" "${rel}" >> "${tmp}"
  done
  mv "${tmp}" "${SUMS}"
  echo "  wrote     ${SUMS}"
fi

status=0
while read -r want rel; do
  [[ -z "${want}" ]] && continue
  got="$(sha "${OUTDIR}/${rel}")"
  if [[ "${got}" != "${want}" ]]; then
    echo "ERROR: checksum mismatch for ${rel}: expected ${want}, got ${got}" >&2
    status=1
  fi
done < "${SUMS}"
listed="$(awk '{print $2}' "${SUMS}" | sort)"
expected="$(for item in "${FILES[@]}"; do echo "${item%% *}"; done | sort)"
if [[ "${listed}" != "${expected}" ]]; then
  echo "ERROR: ${SUMS} does not list exactly the pinned files." >&2
  status=1
fi
[[ "${status}" -eq 0 ]] && echo "[$(date '+%Y-%m-%d %H:%M:%S')] fetch_biowasm: all files verified"
exit "${status}"
