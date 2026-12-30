# tools/

Utility binaries and scripts that aid engine/GUI development. **Not** a catch-all for misc files — each subdir has a specific justified purpose.

## Subdirs

- `http-test-helper/` — Local HTTP mock server used by `test/Base_Tests`. Java, built via SBT.
- `enso4igv/` — Enso language support for the GraalVM Ideal Graph Visualizer (IGV). Load this when debugging Truffle compilation graphs. See [Runtime-Guide](https://github.com/jdunkerley/enso/wiki/Runtime-Guide) §Tips.
- `performance/` — Engine benchmarks and analysis scaffolding (`engine-benchmarks/`: a Python tool that downloads the fork's benchmark workflow artifacts to compare runs locally, #363; `benchmark-analysis/`).
- `ci/` — CI helper scripts: `find-backend.mjs` (the develop backend IDE packaging can reuse, #774), `windows-installer-smoke.ps1` (installs, starts and uninstalls the Windows installer in IDE packaging, #251), `wait-for-macos-runner.sh` (gates jobs for the self-hosted Mac, #288), `check-workflows.mjs` (the workflow policy check: the rules the retired CI generator's tests enforced, run in CI over `.github/workflows` and composite actions; test with `node --test tools/ci/*.test.mjs`), `prune-caches.mjs` (the weekly Actions cache pruning, #314; `--dry-run` lists what it would delete) and `toolchain-pins.mjs` (reads the `toolchain:` pins in `build-config.yaml` exactly as `setup-jvm` does, for the policy and `tools/build-scripts`' `toolchain-check`).
- `build-scripts/` — TypeScript package with the build logic: `version`,
  `toolchain-check`, `ide-local` (a developer's whole IDE build) and the CI
  commands. Node runs it directly; see its CLAUDE.md.
- `pre-commit/` — `format-staged.mjs`, the Rust/Java/Scala half of the pre-commit hook (`lint-staged.config.mjs` at the root calls it). Must skip with a notice, never fail, when a tool is missing; see "Formatting hook" in `docs/CONTRIBUTING.md`.
- `legal-review/`, `legal-review-helper/` — Third-party dependency license-review inputs and helpers.
- `simple-library-server/` — Minimal HTTP library-server stub for testing the library download flow without touching the real library repository.
- `wsl/` — `enso-toolchain.sh`, the script a WSL command sources to get the pinned GraalVM, sbt, GraalPy, Node and Rust (copied to `~/.enso-toolchain.sh`); its CLAUDE.md says how to install the toolchain it looks for.
- `stdlib-dev/` — `stdlib-dev.ps1`, which links a checkout's standard library sources into the installed IDE as local libraries, so a docs or widget change is seen after a ~10 s compile and a project reopen; its CLAUDE.md has the loop.
- `standby-preload/` — `generate.mjs`, which turns a `-Xlog:class+load` log of a Language Server boot into the standby engine's preload list (`engine/runner`, "Standby mode").

## Conventions

- Each tool must stay runnable without the full repo build. If it needs the engine, make that explicit via environment variables or args.
- Don't put production code here: it belongs in `engine/` or `lib/`.
