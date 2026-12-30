# .github

GitHub Actions workflows, the composite actions they share, and repository
settings. Every workflow is hand-written YAML (build simplification;
`docs/superpowers/specs/2026-10-20-build-simplification-design.md`).

## Layout

- `workflows/*-pull-request.yml` — the entry points for pull requests and
  `develop` pushes (✨ Engine, ✨ GUI, ✨ IDE, ✨ WASM, 🍎 macOS). Each runs its
  `*-changed-files.yml` gate, calls the matching checks workflow, and ends in an
  aggregator job.
- `workflows/*-changed-files.yml` — path gating: which files start which checks.
  A deleted file counts: the gates read the `changed-files` action's
  `any_modified` / `all_modified_files` (added, copied, modified, renamed and
  deleted), never `any_changed` / `all_changed_files`, which leave deletions out
  and would let a PR that only deletes files skip the checks (#441). The gates'
  own outputs keep the `any_changed` names; `check-workflows.mjs` fails a
  workflow that reads the ACMR outputs from a `changed-files` step.
  `std-libs-labels.yml` follows the same rule: removing an API file is an API
  change.
- `workflows/engine-checks.yml` + `engine-checks-platform.yml`,
  `ide-packaging.yml`, `gui-checks.yml`, `wasm-checks.yml`, `macos-checks.yml` —
  the checks, callable (`workflow_call`) and mostly startable by hand
  (`workflow_dispatch`). `ide-packaging.yml` also measures the open time, with
  `app/electron-client/perf/openTime.ts`, after the package tests (Note [Open
  Time In CI]). A hand-started run with `macos` also builds the unsigned macOS
  `.dmg` on the self-hosted Mac and uploads it as `ide-macos` (Note [macOS
  Packaging On Request]); pull requests never do.
- `workflows/changelog.yml`, `std-libs-labels.yml` (called from
  `engine-pull-request.yml`), `formatting.yml`, `enso4igv.yml`,
  `workflow-lint.yml`, `build-scripts.yml` — single-purpose pull-request
  workflows. `build-scripts.yml` type-checks, lints and tests
  `tools/build-scripts`.
- `workflows/docs-site-build.yml`, `docs-site.yml`, `docs-site-deploy.yml` — the
  user documentation site: built in the engine checks from the run's
  distribution (and its catalogues uploaded as `docs-site-catalogues`), built on
  pull requests that change only the site from develop's catalogues (Note [Docs
  Site Catalogues]), and deployed from develop to GitHub Pages when the
  `DOCS_SITE_DEPLOY` variable is `true` (Note [The Docs Site Deploy Is Switched
  On By A Variable]). A pull request that changes only `docs-site/` runs
  `docs-site.yml`, not the GUI checks (`gui-changed-files.yml` leaves it out).
- `workflows/release.yml`, `promote.yml`, `nightly.yml` — releases.
  `promote.yml` (by hand, or from `nightly.yml`'s daily cron) computes the
  version and calls `release.yml`, which drafts the release, builds and uploads
  the installers and publishes it with `tools/build-scripts`' `release` command
  (Note [Where The Release Logic Lives] in `release.yml`). A release needs the
  macOS `.dmg` (#258): `release.yml` waits 12 minutes for the self-hosted Mac
  (`enso-mac`) and fails when it is offline, before a draft exists; the macOS
  jobs have no `continue-on-error`; and `publish-release` needs their success
  (`release publish` also refuses a draft with no installer for a platform). The
  checks (`engine-checks-nightly.yml`, `macos-pull-request.yml`) may still skip
  the Mac; `check-workflows.mjs` encodes both. Change them only together with an
  rc release test. `engine-checks-nightly.yml` (by hand) adds macOS and Oracle
  GraalVM to the engine checks, `extra-nightly-tests.yml` (by hand) the suites
  that need the Snowflake and Enso Cloud secrets, and `macos-checks.yml` the
  self-hosted Mac's checks for `macos-pull-request.yml`; all three call
  `engine-checks-platform.yml`.
- `workflows/engine-benchmark.yml`, `std-libs-benchmark.yml` — benchmarks,
  started by hand. Their artifacts are the only output: the upstream
  `bench-upload.yml` was removed (#307), as the fork has no results repository.
- `workflows/prune-caches.yml` — weekly (and by hand, with `dry-run`): deletes
  the Actions caches of closed PRs, caches not accessed for 7 days, and
  superseded `sbt-deps-*` / `node-cache-*` entries, with
  `tools/ci/prune-caches.mjs` (#314). `actions: write` only.
- `actions/` — composite actions: `setup-node`, `setup-rust`, `setup-jvm`
  (GraalVM CE, or Oracle GraalVM with `edition: oracle`, sbt, optionally `flatc`
  and GraalPy at the `toolchain:` pins in `build-config.yaml` and the
  `rust-toolchain.toml` Rust toolchain, plus the sbt dependency cache),
  `git-clean`, `setup-build-scripts` (install `tools/build-scripts`'
  dependencies only), `download-engine-distribution`.
- `actionlint.yaml` — actionlint's configuration; each ignore says why it stays.
- `settings.yml`, `mergify.yml` — inherited from upstream. Neither is live on
  this fork: the branch rules are a repository ruleset, which requires no status
  check.

## Conventions

- **Never cache vitest's results** (`**/node_modules/.vite/vitest`). Its
  sequencer runs the files that failed last time first, so a failure saved into
  a PR's cache makes that file run first on every later run, at t=0 while the
  other packages are still collecting, and fail again under the load (#628, six
  runs). `gui-checks.yml` excludes the directory from both cache `path` lists
  and deletes any restored copy.
- **Keep the aggregator names verbatim:** "Engine Required Checks", "GUI
  Required Checks", "IDE Required Checks", "WASM Required Checks". They are what
  a reviewer (or a ruleset) looks for.
- **Every `pull_request` trigger ignores `docs/superpowers/**`** (or uses a
  `paths` whitelist that leaves it out). `tools/ci/check-workflows.mjs` fails
  any workflow that forgets.
- **Every job sets `timeout-minutes`** (a hung job otherwise runs for GitHub's
  default of 6 hours): 90 for tests, 45 for builds, 30 otherwise, raised where a
  job's slowest recent run needs more than 1.5x headroom (the engine and backend
  builds use 60). JVM Tests, split in two parts since #433, keeps 90: the slower
  part's runs are well under 60 min, and the spec caps a hung job at 1.5 h.
  `check-workflows.mjs` fails a job without one; jobs that call a reusable
  workflow are exempt, as the called jobs carry it.
- **Every workflow has a top-level `permissions:`** (`contents: read` at least;
  the repository's default token can write). A job that needs more has its own
  block, which replaces the top-level one, so it repeats `contents: read`. A
  called workflow's token cannot exceed its caller's, so a caller grants the
  union of what the workflows it calls need (`*-pull-request.yml`, and the
  `release` job of `promote.yml`, which `nightly.yml` repeats). What is granted
  and why: `checks: write` for the test reporters (`dorny/test-reporter`) and
  the lint annotations; `pull-requests: write` for labels and the latest-release
  pull request; `contents: write` for release drafts, uploads and the
  latest-release branch; `actions: read` for downloading another run's artifacts
  (a download from the same run needs none); `actions: write` for
  `prune-caches.yml`; `pages: write` and `id-token: write` for the Pages deploy
  (`docs-site-deploy.yml` only). `check-workflows.mjs` fails a workflow without
  a top-level block.
- **A new workflow or composite action used by the engine checks goes on the
  list in `engine-changed-files.yml`**, or a change to it will not run them.
  `ide-changed-files.yml` already covers all of `.github/**`.
- **App-only PRs package with develop's backend.** A PR to `develop` that
  changes no engine file (`engine-changed-files.yml`) and none of the files the
  backend build reads outside the engine paths (`backend_changed` in
  `ide-changed-files.yml`: the root `package.json`, `pnpm-lock.yaml`,
  `pnpm-workspace.yaml`, and `ide-packaging.yml`) gets `build_backend: false`,
  and `ide-packaging.yml` downloads the `backend-<os>` artifacts of the newest
  push run of `ide-pull-request.yml` on develop whose commit is an ancestor of
  the commit being packaged (the PR's merge commit) with none of those files
  different (`find-backend`, `tools/ci/find-backend.mjs`, which reads both
  lists; #774). It builds the backend when no run qualifies. Any of those
  changes in the PR, a PR to another base branch (stacked), or the
  `CI: Build IDE` label builds it too; develop and releases always do. The
  engine bundle holds no app code since the engine-hosted ydoc server went, so
  the ydoc packages are not on the list.
- **The `CI: Open perf` label measures the open time.** On a pull request to
  `ide-pull-request.yml` it makes the packaging run (as `CI: Build IDE` does)
  and passes `open_perf: true`; develop pushes measure it too, and a
  hand-started `ide-packaging.yml` with `open_perf`. It measures the default
  engine, the JVM. Adding or removing the label starts a run, and removing it
  cancels a packaging run in progress, so every unrelated-label test in
  `ide-pull-request.yml` names both labels (`checkOpenPerf` in
  `tools/ci/check-workflows.mjs` fails one that does not). The measuring steps
  continue on error: they warn and never fail, as shared runners are noisy.
- **One OS/arch set is one `strategy.matrix`**, with `fail-fast: false`. Where a
  platform's failure must not skip or delay the other platform's jobs, the
  platform is a reusable workflow called with a matrix (`engine-checks.yml`);
  where waiting costs no wall-clock time, legs use `if: ${{ !cancelled() }}`
  (see Note [Platform Legs Run Despite The Other Platform's Failure] in
  `ide-packaging.yml`).
- **A reusable workflow called with a matrix has no `concurrency:`**: its legs
  would share the group and cancel each other.
- **The standard library tests are sharded and selected** (Note [Standard
  Library Test Selection]): each suite that runs "every project but ..." runs as
  the shards of `tools/ci/stdlib-test-map.yaml` (the AWS and Microsoft suites
  stay one job each, and the self-hosted Mac passes `stdlib-shards: false` and
  runs each suite whole; Table, SQLite and Postgres are shards of their own
  projects, the Postgres one only where the suite has a Postgres, and a shard
  can `split` into slices of one project's test groups through
  `ENSO_TEST_GROUP_FILTER`, though none does now), and a pull request runs only
  the projects its changed files can affect; develop runs all. Add a new library
  or test project to the map.
- **Composite actions keep the shell a step had**: PowerShell on Windows, bash
  elsewhere, as two steps with `runner.os` conditions. A composite step must
  name its shell, and on Windows `tar` behaves differently under Git Bash.
- **`ENSO_CI_CLEAN_BUILD`**, set at the top of a workflow, decides whether
  `git-clean` cleans: the `CI: Clean build required` label, a run on `develop`,
  or the `clean_build_required` input. A workflow that uses `git-clean` defines
  it as a string (top level or job), the cleanup after the work runs
  `if: always()`, and every local action comes after `actions/checkout`;
  `check-workflows.mjs` fails one that does not.
- **A job's `runs-on` (and a caller's `with.os`) that reads `matrix.<key>` must
  find the key in the job's own `strategy.matrix`**, so the macOS rules can see
  which legs are macOS. `paths:` and `paths-ignore:` are matched as real globs
  against a spec file (`'**'` does not leave the specs out).
- **Actions are pinned by major tag** (`@v5`), as everywhere here (the one
  exception, `ataylorme/eslint-annotate-action`, is pinned to a full commit SHA
  with its version in a trailing comment); a new third-party action or image
  must be at least two weeks old. The actionlint image is pinned to an exact
  version.
- **A job that runs `sbt` itself uses `setup-jvm` first.** Jobs that resolve the
  same build share a `cache-key` (`engine` for the engine build, JVM tests, lint
  and the IDE's backend), so that one ~830 MB entry per OS serves them all: the
  repository's Actions cache is capped at 10 GB. Give a distinct key only to
  jobs that resolve different dependencies. Only `develop` saves the cache, and
  a job that merely reuses another's passes `cache-save: "false"` (enso4igv and
  the stdlib tests restore the `engine` entry). `formatting.yml` has its own,
  `formatting-<hash of .scalafmt.conf>`: the `engine` entry lacks scalafmt,
  which was then downloaded on every run (#982). The key hashes only
  `build.sbt`, `project/*.sbt`, `project/Dependencies.scala` and
  `project/build.properties` (Note [The sbt Dependency Cache Key]). The Linux
  stdlib tests also cache GraalPy's pip wheels, `~/.cache/pip-graalpy`
  (`graalpy-pip-Linux-<GraalPy version>`, saved on `develop` by the jobs that
  run `Examples_Tests` (on Linux, the JVM "Others" shard; a job that does not
  run it never saves); Note [GraalPy Wheel Cache] in
  `engine-checks-platform.yml`), so `Examples_Tests` stops compiling numpy for
  GraalPy (12-13 min); `setup-jvm` exposes the pinned version as its
  `graalpy-version` output. The engine jobs that compile Rust share a Rust cache
  (`setup-rust`, key `engine`, `v0-rust-engine-<OS>-…`, saved on develop by the
  build job only) and build into `../cargo-target` (Note [The Engine's Cargo
  Target Directory]). A job whose sbt tasks compile the Rust parser passes
  `rust: "true"`. Quote `-D` arguments (`sbt "-Dsbt.server.autostart=false" …`):
  on Windows, PowerShell splits an unquoted one at its first dot.
  `tools/ci/check-workflows.mjs` fails a job that runs `sbt` before `setup-jvm`,
  and fails `build-config.yaml`'s pins if they drift from `graalVersion`
  (`graalvm-jdk`), `graalMavenPackagesVersion` (`graalvm`), `graalPyVersion`
  (`graalpy`), `flatbuffersVersion` (`project/Dependencies.scala`) or
  `sbt.version` (`project/build.properties`). `setup-jvm` installs GraalVM CE
  with `graalvm/setup-graalvm` when the release and the JDK share a version
  (25.0.x), and otherwise downloads the innovation release's archive itself and
  checks its `.sha256` (Note [GraalVM Innovation Releases] in its `action.yml`);
  GraalPy's asset name is read from its release. It counts `sbt` (and `sbt.bat`)
  as a command after inline `VAR=value` assignments and wrappers (`timeout`,
  `time`, `env`, `nice`, `xvfb-run`, `cmd /c`), inside `bash -c` and
  `pwsh -Command` scripts and local composite actions, and behind any
  `tools/build-scripts` command that starts sbt (one whose entry point imports
  `src/lib/sbt.ts`), run as a package script or with plain node.

## Where the build logic lives

Workflows call sbt directly for the engine, and `tools/build-scripts` for what
needs more than one tool. A job that runs a distribution built by another job
(lint, benchmarks) uses that job's version, from its outputs, not sbt's default
`0.0.0-dev`: see Note [Lint Reads The Distribution's Version] in
`engine-checks-platform.yml`.

| Workflow › job                                            | Step                                                                                                                             | Set up by                                    |
| --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| `formatting.yml`, `enso4igv.yml`                          | `sbt …`                                                                                                                          | `setup-jvm`                                  |
| `engine-benchmark.yml`                                    | `sbt runtime-benchmarks/bench` (`benchOnly <name>`)                                                                              | `setup-jvm`                                  |
| `std-libs-benchmark.yml`                                  | `sbt std-benchmarks/bench` (`benchOnly <name>`)                                                                                  | `setup-jvm`                                  |
| `engine-checks-platform.yml` › Enso Code Lint             | `sbt lintEnso` (version from the build job), `sbt checkEnsoSyntax`                                                               | `setup-jvm`                                  |
| `engine-checks-platform.yml` › Build Engine Distribution  | `version`, then `sbt "clean; all ciBuildEngineDistribution"`                                                                     | `setup-jvm`, `setup-build-scripts`           |
| `engine-checks-platform.yml` › JVM Tests                  | `sbt …` steps (`buildEngineDistributionNoIndex; …`, two parts, #433)                                                             | `setup-jvm`                                  |
| `engine-checks-platform.yml` › Benchmarks                 | `sbt … runtime-benchmarks/bench` (version from the build job)                                                                    | `setup-jvm`                                  |
| `engine-checks-platform.yml` › API check                  | `corepack pnpm --filter build-scripts run stdlib-api-check`                                                                      | `setup-jvm`, `setup-build-scripts`           |
| `engine-checks-platform.yml` › Standard Library test plan | `corepack pnpm --filter build-scripts run stdlib-test-plan`                                                                      | `setup-build-scripts`                        |
| `engine-checks-platform.yml` › stdlib tests               | `corepack pnpm --filter build-scripts run stdlib-test <suite> --only <projects>`                                                 | `setup-jvm` (GraalPy), `setup-build-scripts` |
| `engine-checks-platform.yml` › Docs site                  | `docs-site-build.yml`: `generate`, `check-examples`, `build`, `test:e2e` (`typecheck`, `lint`, `test:unit` from `docs-site.yml`) | `setup-node`, `setup-jvm` (`check-examples`) |
| `docs-site.yml` › Find develop's catalogues               | `gh api` (artifact list, compare); no build                                                                                      | —                                            |
| `docs-site-deploy.yml`                                    | `actions/deploy-pages`                                                                                                           | —                                            |
| `changelog.yml`                                           | `actions/github-script` (`pulls.listFiles`)                                                                                      | —                                            |
| `ide-packaging.yml` › Build Backend                       | `version`, then `sbt "clean; all buildEngineBundle"`                                                                             | `setup-jvm`, `setup-build-scripts`           |
| `ide-packaging.yml` › Find develop's backend              | `node tools/ci/find-backend.mjs` (`gh api`, `git diff`); no build                                                                | —                                            |
| `ide-packaging.yml` › Package New IDE                     | `corepack pnpm --filter build-scripts run ide-build`                                                                             | `setup-build-scripts`                        |
| `ide-packaging.yml` › Package New IDE                     | `corepack pnpm --filter enso run perf:open` (develop, `CI: Open perf`, by hand)                                                  | —                                            |
| `release.yml`                                             | `release create-draft`, `upload-ide`, `publish`, `update-latest-version`; `buildEngineBundle`; `ide-build`                       | `setup-jvm`, `setup-build-scripts`           |
| `promote.yml`                                             | `release promote <designator>`                                                                                                   | `setup-build-scripts`                        |
| `engine-checks-nightly.yml`, `macos-checks.yml`           | calls of `engine-checks-platform.yml`                                                                                            | —                                            |
| `extra-nightly-tests.yml`                                 | `engine-checks-platform.yml`, then `stdlib-test <suite>`                                                                         | `setup-jvm` (GraalPy), `setup-build-scripts` |

## Checking a change

- `actionlint` (Linux, from WSL): download the pinned release once, then run it
  from the repository root with shellcheck:

  ```bash
  wsl -e bash -lc 'cd /mnt/c/Repos/Enso/ide && ~/tools/actionlint-1.7.12/actionlint -shellcheck ~/tools/shellcheck-v0.11.0/shellcheck'
  ```

- `node tools/ci/check-workflows.mjs` and `node --test tools/ci/*.test.mjs` —
  the workflow policy (the rules the generator's tests enforced) and its tests.
- Workflow Lint also runs on standard library and test project changes: it
  checks `tools/ci/stdlib-test-map.yaml` against their imports. A new library,
  `std-bits` directory, test project or cross-library import needs an entry
  there; the failure message says which.
- A pull request from a branch of this repository runs **its own** workflow
  files and composite actions, so the PR's checks are the test of a workflow
  change. A workflow that only runs by hand is tested with
  `gh workflow run <file> --ref <branch>`, which runs the branch's version.
