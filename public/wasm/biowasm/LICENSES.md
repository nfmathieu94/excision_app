# Third-party WebAssembly files (self-hosted)

The files under this directory are served with the app so that it never contacts biowasm.com at runtime.
They were downloaded by `scripts/fetch_biowasm.sh` (checked 2026-12-14); `SHA256SUMS` lists their checksums
(`bash scripts/fetch_biowasm.sh --verify` re-checks them; `tests/unit/biowasm-files.test.ts` does the same in CI).

| Path | What | Source | Licence |
|---|---|---|---|
| `muscle/5.1.0/muscle.js`, `muscle/5.1.0/muscle.wasm` | MUSCLE multiple sequence aligner by Robert C. Edgar, compiled to WebAssembly by the Biowasm project | <https://biowasm.com/cdn/v3/muscle/5.1.0/>; MUSCLE source: <https://github.com/rcedgar/muscle> tag `5.1.0` (commit `6c601163998616bb88991931e443c645858e162c`); build script and patches: <https://github.com/biowasm/biowasm/tree/444e94bbe6f8a7adf1e210129e3fc1492936c443/tools/muscle> | **GPL-3.0** (MUSCLE's `LICENSE` at tag 5.1.0; copy in `licenses/MUSCLE-LICENSE.txt`) |
| `base/1.0.0/base.js`, `base/1.0.0/base.wasm` | Biowasm base module (shared virtual file system used by Aioli) | <https://biowasm.com/cdn/v3/base/1.0.0/>; source <https://github.com/biowasm/biowasm> | MIT (`licenses/BIOWASM-LICENSE.txt`, biowasm commit `444e94bbe6f8a7adf1e210129e3fc1492936c443`) |
| (bundled JS, not in this folder) `@biowasm/aioli` 3.2.4 | Loader that runs the WebAssembly tools in a Web Worker | npm `@biowasm/aioli@3.2.4`; <https://github.com/biowasm/aioli> tag `v3.2.4` | MIT (`licenses/AIOLI-LICENSE.txt`) |

## Notes
- The app's own code is MIT-licensed (`LICENSE` at the repository root); MUSCLE stays a separate GPL-3.0
  component.
- MUSCLE is GPL-3.0 (verified from `LICENSE` in the official repository at tag `5.1.0`, and the repository licence
  reported by GitHub). The app does not modify MUSCLE; it runs the unmodified Biowasm build as a separate program
  in a Web Worker. The corresponding source is the MUSCLE tag above plus the Biowasm build script and patches in
  `tools/muscle/` of the Biowasm repository at commit `444e94bbe6f8a7adf1e210129e3fc1492936c443`.
- The Biowasm build labelled `5.1.0` reports itself as `muscle 5.2.linux32` (built Nov 8 2023) when run
  (`muscle -version`); the app records that self-reported string in reports alongside the package path
  `muscle/5.1.0`.
- Biowasm and Aioli are MIT-licensed (repository `LICENSE` files, copies in `licenses/`).
