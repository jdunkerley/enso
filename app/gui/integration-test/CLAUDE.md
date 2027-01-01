# gui/integration-test

Playwright-based integration tests for the GUI. Organized by feature subtree,
mirroring `src/`.

**Type-checked in CI** (`tsconfig.node.json`, run by `app/gui`'s `typecheck`
script alongside the app's own `tsconfig.app.json` — see #141). If a new file
here imports a type or helper from `src/` that isn't already reachable,
`vue-tsc --noEmit -p tsconfig.node.json` fails with `TS6307` naming the missing
file; add it to `tsconfig.node.json`'s `include` list (see the gotcha in
`app/gui/CLAUDE.md` — do not widen it to a `src/**` glob).

- `dashboard/` — Dashboard feature flows (project list, settings).
- `project-view/` — ProjectView feature flows (create nodes, connect edges, open
  visualization).
- `actions/` — Reusable test actions (page-object-style helpers).
- `mock/` — Mocks for the local backend (`localApi.ts`), the Language Server,
  feature flags and the Electron API. Dashboard tests run against these by
  default.
- `base.ts` — Playwright base test fixture (provides the loaded drive page,
  mocked env, debug logging).

## Run

```
cd app/gui
pnpm test:integration          # headless
pnpm test-dev:integration      # UI mode
```

Single projects:
`corepack pnpm exec cross-env NODE_ENV=production playwright test --project="Integration Tests"`.
`PROD=true` builds and previews instead of running the dev server.

To run only some spec files: `pnpm test:integration -- <files>` does **not**
filter, it runs the whole suite; use
`corepack pnpm exec playwright test <files>` instead.

### On native Windows

The same commands work from PowerShell, Git Bash or `cmd.exe` (#21). Linux — WSL
or CI — stays the reference: check anything timing- or rendering-sensitive there
before trusting a Windows result. Differences to know about:

- **Screenshot comparisons are skipped off Linux.** Baselines are `*-linux.png`
  only, and Chromium rasterises text differently on Windows (about a fifth of
  the code-font samples' pixels differ). Use `expectScreenshot` from
  `integration-test/screenshot.ts`, never `expect(page).toHaveScreenshot`
  directly: it compares on Linux and elsewhere records a `screenshot skipped`
  annotation, while the rest of the test still runs. Do not commit `*-win32.png`
  files — `--update-snapshots` on Windows has nothing to write through the
  helper, but a direct `toHaveScreenshot` would create them.
- **The mocked filesystem is POSIX-style.** Join its paths with `posix.join`
  (`node:path`), not `join`: the tests run in Node on the host, so `join` writes
  backslashes into them on Windows.
- **Shutdown.** Playwright ignores `gracefulShutdown` on Windows and kills the
  web server's process tree with `taskkill /T /F`; nothing is left listening on
  the port afterwards.
- The `webServer` command must stay shell-neutral: it runs through `cmd.exe` on
  Windows, so no POSIX paths, no `VAR=value` prefixes, and no `.bin` shims
  (`playwright.config.ts` runs Vite's `bin/vite.js` with `node`).

## Caveats

- `DASHBOARD_TESTS=true` switches the run to a mocked backend (see
  `vite.config.ts`).
- The Rust parser is imported as an ESM WebAssembly module
  (`import * as wasm from './rust_ffi_bg.wasm'` in `app/rust-ffi/dist/`). Node
  24 supports this unflagged; on Node 22 it needs
  `NODE_OPTIONS='--experimental-wasm-modules'`, which is why `.node-version`
  pins 24.
- Install browsers once with `pnpm run playwright:install` (Chromium only).
- **Playwright is pinned exactly** in the workspace catalog
  (`pnpm-workspace.yaml`), because each release bundles a different Chromium and
  these tests are timing-sensitive. It was held at 1.55.1 for a while (#32): on
  1.63.0 the three `sorting and copying` tests in `tableVisualisation.spec.ts`
  were ~3x flakier. The cause was a race in our table (range selection updated
  from AG Grid's deferred cell events, so a Mod+C could overtake a Shift+Click),
  fixed in #136; the newer Chromium only widened the window. Bump it by
  re-measuring the full spec on both versions, as #32 describes.
- Switching between branches that pin different Playwright versions needs
  `corepack pnpm exec playwright install chromium` each way — they use different
  Chromium revisions, and the error ("Looks like Playwright Test or Playwright
  was just installed or updated") doesn't make the branch switch the obvious
  cause.
- **These tests are timing-sensitive.** Several pass in isolation and only fail
  under `--workers=2` with the whole spec running. When judging whether a change
  broke something here, run the full spec several times on both branches and
  compare rates — a single run proves nothing either way.
- **`TEXT` comes from `enso-common`'s compiled `dist/`**, not its sources: the
  Node side resolves the package's `import` condition. A text key added to
  `english.json` is `undefined` in a spec (failing as
  `Cannot read properties of undefined (reading 'unicode')`) until
  `corepack pnpm --filter enso-common run compile`.
- **The app under test also imports the workspace packages' `dist/`**, so a
  reused worktree or clone keeps running the old shared code after a merge or
  checkout. A missing export then stops the app on "Loading Enso..." and every
  spec times out waiting for the drive; the trace's console shows
  `does not provide an export named …`. Run
  `corepack pnpm -r --if-present run compile` before trusting a local run.
- CI runs with a matrix of {dashboard, project-view} × {chromium}. Don't add
  cross-suite test IDs — they must stay independent.

## Accessibility checks

`dashboard/accessibility.spec.ts` is the dashboard's accessibility safety net
(#81). It runs in every CI build, as part of the ordinary suite.

- **axe-core** (`@axe-core/playwright`, WCAG 2.0–2.2 A/AA rules) scans three
  screens — drive, settings, and the asset panel (scanned on its Documentation
  tab) — through `expectNoNewAxeViolations` in `accessibility.ts`. Each screen
  has a baseline, `accessibility-baseline/<screen>.json`: the violations the
  dashboard had when the check came in, keyed by rule id and (normalized) target
  selector. A violation not in the baseline fails the test; a baseline entry
  that no longer occurs is only annotated, so a fix never breaks the build.
- **axe runs only once the page's animations have settled**
  (`waitForAnimationsToSettle`). Layout rules such as `target-size` otherwise
  measure a panel mid-slide: the asset panel's Fullscreen button failed
  `target-size` in 2 of 10 runs until this wait went in. Scan a new screen the
  same way, and check it repeatedly (`--repeat-each=10 --workers=2`) before
  trusting its baseline.
- **Regenerating a baseline:** on Linux (WSL), with
  `UPDATE_AXE_BASELINE=true corepack pnpm exec playwright test --project="Integration Tests" integration-test/dashboard/accessibility.spec.ts`.
  Review the diff: a removed line is a fix, an added line is a new violation and
  needs a reason in the PR. `@axe-core/playwright` is pinned exactly for this
  reason (see `package.json`'s `"//"`); a bump means a regenerated baseline in
  the same PR.
- The local versioning UI has its own scans, one baseline per state, so that
  regenerating one cannot overwrite another (`UPDATE_AXE_BASELINE` writes the
  file on every call): `dashboard/localVersioningAccessibility.spec.ts`
  (Settings → Local → Versions, `settings-versions-*.json`) and
  `project-view/localVersioningAccessibility.spec.ts` (the save controls and
  dialogs, `project-save-*.json`), all empty.
- **Accessibility-tree snapshots** (`toMatchAriaSnapshot`) pin the roles, names
  and states of the drive table header, the drive table's `grid` (its name, row
  groups and selected row, #208), the user menu (local items only) and the
  settings sidebar. They are partial on purpose — no unnamed icons or other
  incidental nodes — so they hold the dashboard to the contract, not to its DOM.
  When a change alters a tree deliberately (e.g. the user menu becoming a `menu`
  of `menuitem`s), update the snapshot in the same PR
  (`--update-snapshots --update-source-method=overwrite`) and say why.

## Framework-neutral locators

The page objects locate things only by role, accessible name, text, or an
explicit `data-testid`, so that they survive a change of implementation. Do not
use:

- state attributes and styling classes (`data-selected`, `data-pressed`, …) —
  use the ARIA state instead (e.g. `getByRole('row', { selected: true })`: drive
  rows carry `aria-selected`; the drive table itself is `getByRole('grid')`);
- toast library classes — toasts are inside `getByTestId('toast-host')`;
- generated or framework ids — use a `data-testid` and `getByTestId` instead;
- waits for an animation's duration — wait for the resulting state
  (`toBeHidden()`, `toHaveCount(0)`) instead.

A `data-testid` is a contract: keep it on the equivalent element. The ones the
page objects rely on include `drive-view`, `asset-row`, `asset-row-name`,
`dummy-row`, `parent-directory-row`, `context-menu`, `modal-dialog`,
`right-panel`, `asset-search-bar`, `directory-row-navigate-button` and
`toast-host`.

## Port parity checklist

Every PR that ports part of the dashboard to Vue copies this into its
description and ticks it off. The flake baseline it compares against is
`docs/superpowers/specs/2026-09-30-dashboard-test-baseline.md`.

- [ ] Full dashboard suite (`integration-test/dashboard/`) run ≥5 times on
      **both** the PR and its base, in WSL/Linux with CI's settings (the
      commands are in the baseline doc); per-spec pass rates no worse than the
      base's.
- [ ] `accessibility.spec.ts` passes, with no baseline entry added — or each
      added entry explained — and entries the port fixed removed from the
      baseline.
- [ ] Accessibility-tree snapshots unchanged, or updated deliberately with the
      reason given.
- [ ] Page objects still framework-neutral (see above); every `data-testid` and
      accessible name the tests use survives on the Vue side.
- [ ] Vue unit tests for the ported components, mounted with
      `mountWithProviders` (`src/utils/testing/mountWithProviders.ts`).
- [ ] Keyboard-only pass over the ported screen: reach and operate every control
      with Tab, Shift+Tab, Enter, Space, Escape and the arrow keys; focus stays
      visible, and returns to the trigger when a menu or dialog closes.
- [ ] Electron e2e (`app/electron-client/tests/`), **only** when the port
      touches a flow an Electron spec drives; then run the specs that drive it.
      They need a packaged build. The flows:
  - dashboard: `waitForDashboard` (`electronTest.ts`);
  - drive: `drive-view`, `asset-row-name`, the New Project button, a project
    row's context menu → Duplicate (`localWorkflow.spec.ts`);
  - project tabs: the welcome project's `tab` and its close button
    (`closeWelcome`);
  - project rename from the editor, checked back in the drive's row names
    (`localWorkflow.spec.ts`).

## Writing tests

- Use page-object-style helpers from `actions/`, not raw selectors.
- Mock at the boundary (HTTP / LS), not inside components.
- **The mock's state is reset for each test** by the automatic `mockState`
  fixture (`resetMockState` in `mock/lsHandler.ts`): overrides set with
  `setMock*`, the documents served and the request logs. New module state in the
  mock belongs in that reset; a spec needs no `afterEach` for it.
- **No cloud requests.** The auto fixture `cloudRequests` (`base.ts`) aborts
  every request matching `CLOUD_URL` (`mock/registerMocks.ts`) and fails the
  test that made it. Local data comes from `localApi` (`addRootDirectory`,
  `addRootFile`, `addRootProject`, `addProjectSources`).
- Local versioning is mocked in `mock/localVersioning.ts` (state,
  `versioning/status`), with each feature's routes in `mock/versioning/`. Git is
  absent by default; a spec opts in through `setupApi.local`.
- The bundled samples' routes (`samples/*`) are mocked in
  `mock/localSamples.ts`: there are none by default; a spec adds them to
  `api.samples` in `setupApi.local` (see `dashboard/localSamples.spec.ts`).
- Avoid `page.waitForTimeout` — prefer role-based `toBeVisible` / `toHaveText`
  assertions.
- **Never leave the cursor on the dashboard's left bar.** It expands over the
  drive panel 550ms after the pointer enters it, covering the toolbar's "New
  Project" and each row's leftmost button. Playwright moves the mouse only once
  its target is uncovered, so the bar never collapses and the click times out
  (`<div class="categories"> from <div class="leftBar expanded"> intercepts pointer events`)
  — but only when the next click lands more than ~550ms later, i.e. on a loaded
  CI runner (#146). Every helper that clicks or drops on the bar ends with
  `parkMouse(page)` (`actions/utilities.ts`: the empty bottom of the right rail;
  the left rail runs the window's full height, so the corner (0, 0) is on it);
  do the same in new ones.
- **Await every Playwright call.** `@typescript-eslint/no-floating-promises` is
  on for this directory (#202): an unawaited `expect.poll`, assertion or action
  races the rest of the test, and one still running when the test returns fails
  it as `locator.boundingBox: Test ended.`
- **A custom matcher is not retried.** Playwright retries only its own
  assertions, so a matcher in `base.ts` must delegate to one, honouring
  `this.isNot` and `this.timeout` (see `toBeSelected`). A single check with a
  short timeout passes or fails depending on whether the app has caught up.
- **Let a panel finish animating before pointing at the graph.** Opening or
  closing the right panel resizes the graph viewport for 250 ms, and meanwhile
  the SVG layer of edges and output-port hover areas lags the nodes, so a port's
  hover area can sit over empty background: a press there drags an edge instead
  of starting a selection brush. `toggleDocsAssetPanel` (and so the `editorPage`
  fixture) waits for the panel's `data-transitioning` marker to clear; do the
  same after anything else that resizes the viewport.
- **The same for a visualization going fullscreen.** "Exit Fullscreen" shows at
  once, while the panel still grows; a canvas or plot sized from a resize
  observer is a frame behind it, so a box measured or a press made then can
  miss. For a scatter plot use `actions.enterScatterplotFullscreen`.
- The engine log stream (`GET /api/engine-logs/stream`) is mocked in
  `mock/localApi.ts`. With no events it answers `end` (`not-open`), and the
  client retries with backoff. A spec adds events with `addEngineLogEvent` /
  `addEngineLogLine` in `setupApi.local`; a fulfilled route closes the stream,
  so events added later arrive as the client reconnects (about every 0.5 s).
- The mock ydoc server marks every index doc it serves with one session id (Note
  [A New Server Session] in `ydoc-shared/yjsModel.ts`), the same for every
  connection, so a socket that only reconnects is not a new session.
  `localApi.replaceServerSession()` starts a new one, as a restarted ydoc host
  would: the GUI makes its project stores again, and its new module docs load
  the mocked sources afresh, without the edits the old ones received (edits that
  never reached the file). `setMockMainFile` before it changes the file "on
  disk" (`project-view/sessionReplacement.spec.ts`, #604).
