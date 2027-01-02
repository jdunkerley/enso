# docs-site

The user documentation site: hand-written guides plus a Components reference
generated from every standard library's `catalogue.json`, one page per function,
each drawn as the graph editor draws it. Docusaurus 3; React is used here and
nowhere else in the repository. Published from `develop` to
`https://jdunkerley.github.io/enso/` (the workflows are in
`.github/workflows/docs-site*.yml`; see "CI"). Design:
`docs/superpowers/specs/2026-11-04-user-docs-site-design.md` (the versioning
design is its section 6); plan:
`docs/superpowers/plans/2026-11-04-user-docs-site.md`.

## Layout

- `docs/` — the pages. `intro.md` and the guides are hand-written;
  `docs/api/index.md` (the Components intro) is hand-written and kept by the
  generator; everything else under `docs/api/` is generated and git-ignored.
- `generator/src/` — the generator (TypeScript, run under `vite-node`):
  `catalogue.ts` and `groups.ts` read a distribution's `lib`; `model.ts`
  classifies entries into pages, paths and indexes; `mdx.ts` turns doc comments
  into MDX (their `##` sections are split by the GUI's
  `ComponentHelp/sections.ts`, imported through `gui.ts`); `componentNode.ts`
  computes the node's props; `pages.ts` writes each page; `sidebarData.ts`,
  `output.ts`, `report.ts` and `main.ts` write the rest and print the report;
  `style.ts` checks the documentation style of the opted-in modules
  (`STYLE_CHECKED_MODULES`), and `main.ts` prints its violations and fails the
  run while `STYLE_GATE` is on (it is); `examples.ts`, `checkExamples.ts` and
  `exampleExceptions.ts` compile and run the standard libraries' examples on an
  engine (see "The example check"). A `*.test.ts` sits beside each.
- `generator/fixtures/` — `lib/` (two small fixture libraries covering every
  case) and `golden/` (`Table.filter`'s real catalogue entry and its reviewed
  page, `Table.filter.mdx`).
- `src/` — `components/ComponentNode.tsx` (the node; its prop types come from
  `generator/src/componentNode.ts`), `theme/MDXComponents.tsx` (makes
  `<ComponentNode>` available to MDX), `css/custom.css` (site colours, link
  underlines), `pages/index.tsx` (the root redirects to the guides).
- `e2e/` — Playwright: axe in both colour modes, keyboard, hover and touch
  tooltips, on the built site.
- `scripts/serve.mts` — the static server for the built site (see Gotchas).
- Generated and git-ignored: `generated/apiSidebars.json`,
  `src/css/groups.generated.css`, `static/img/icons.svg` (the IDE's sprite),
  `build/`, `.docusaurus/`.

## Scripts

```bash
corepack pnpm --filter docs-site run generate -- --fixtures      # fixture reference
corepack pnpm --filter docs-site run generate -- --lib <dist>/lib # the real one
corepack pnpm --filter docs-site run build                       # docusaurus build
corepack pnpm --filter docs-site run serve                       # http://localhost:3210/enso/
corepack pnpm --filter docs-site run test:unit                   # generator tests
corepack pnpm --filter docs-site run test:e2e                    # needs a build
corepack pnpm --filter docs-site run check-examples -- --dist <dist> # needs an engine
```

`typecheck`, `lint` and `test:unit` need no distribution (they run in the GUI
checks through the root `ci:*` scripts). `generate` with `--lib` applies the
function-page floor (`MIN_FUNCTION_PAGES` in `main.ts`) unless
`--min-function-pages` is given; `--fixtures` has none.

A real distribution without building one: the catalogues of the newest green
`develop` engine run.

```bash
run=$(gh run list -R jdunkerley/enso -w engine-pull-request.yml -b develop -s success -L 1 --json databaseId --jq '.[0].databaseId')
mkdir -p "$SCRATCH/dist" && cd "$SCRATCH/dist"
gh run download "$run" -R jdunkerley/enso -n "Engine Distribution (GraalVM CE) (linux, amd64)"
tar -xf built-distribution.tar --wildcards 'built-distribution/*/lib/*/*/*/catalogue.json' 'built-distribution/*/lib/*/*/*/package.yaml'
rm built-distribution.tar
# then: generate -- --lib "$(ls -d "$SCRATCH"/dist/built-distribution/*/*/lib)"
```

Keep `$SCRATCH` outside the checkout.

## CI

Three routes (`.github/CLAUDE.md` has the workflow notes):

- **A. Engine checks.** `engine-checks-platform.yml` › Docs site (Linux, GraalVM
  CE) calls `docs-site-build.yml` with the run's distribution: it extracts the
  catalogues (`scripts/extract-catalogues.sh`), uploads them as
  `docs-site-catalogues`, generates, builds, runs the browser tests and uploads
  the site as `docs-site`. A doc comment that breaks the site fails the PR that
  changes it. It also keeps the whole distribution, sets up GraalVM
  (`setup-jvm`, restoring the `engine` cache without saving it) and runs
  `check-examples` on it before the site build, so a broken example fails the PR
  too.
- **B. Site-only pull requests.** `docs-site.yml` runs when a PR touches
  `docs-site/` or the GUI code the generator loads. It takes the catalogues of
  the newest `develop` run that has them and whose commit is an ancestor of the
  PR's merge commit (Note [Docs Site Catalogues]), then calls the same build
  with `static-checks` (typecheck, lint, unit tests). These PRs do not run the
  GUI checks. One that changes `docs-site/generator/` or these workflows also
  runs `check-examples`, on the engine distribution of that `develop` run, as
  long as the engine and libraries are the same there as in the merge commit
  (Note [The Example Check Needs Develop's Engine] in `docs-site.yml`).
- **C. Deploy.** `docs-site-deploy.yml` publishes a `develop` engine run's
  `docs-site` artifact with `actions/deploy-pages`, only when the repository
  variable `DOCS_SITE_DEPLOY` is `true`.

`docs-site.yml`'s `paths` whitelist must cover every file the generator loads;
`generator/src/workflowPaths.test.ts` crawls the imports of `gui.ts` and fails
when one is missing. Adding an import to `gui.ts` that leaves the listed
directories means adding a path. The globs cover whole packages
(`app/ydoc-shared/**`, `app/common/**`), so most PRs touching those also run
route B (about 8 minutes); route A runs on every engine-checked PR (about 7.5
runner-minutes, off the critical path). Both are accepted costs. No pnpm-store
or Playwright-browser cache yet: each run installs cold.

**Preview a PR's site:** download the `docs-site` artifact of the PR's run,
unzip it into `docs-site/build`, then
`corepack pnpm --filter docs-site run serve`.

**One-time Pages setup (the repository owner):** Settings › Pages › Source
"GitHub Actions"; Settings › Environments › `github-pages` › deployment branches
`develop` only; Settings › Variables › Actions: `DOCS_SITE_DEPLOY` = `true`.
Until then the deploy job is skipped. After the first deploy check
`curl -sI https://jdunkerley.github.io/enso/docs/api/Standard.Table/Table/Table.filter`
answers a 301 to the slashed URL (OQ 8, the GitHub Pages half); if not, add the
redirect another way.

## Rules

- **The generator imports the IDE's code, never copies it**, and only through
  `generator/src/gui.ts` (PR 3's workflow path list is checked against it). The
  site and the IDE's help panel agree because they run the same functions:
  `documentationData`, the Lezer `ensoMarkdownParser`, `prerenderMarkdown`,
  `extractMetadata`, the group colours, the icon rule, `isRequiredArgument`,
  `projectPathKey` and `apiPath` (`app/common/src/docsSite/apiPath.ts`, which
  the IDE's documentation links will use too). When a GUI module will not load
  in Node, move the needed code into a module that does, re-export it from the
  old place, and import it from the new one. Moves made so far, each because its
  old module reached the WASM parser, Vue or the suggestion database:
  `prerenderMarkdown` (`ydoc-shared/ast/prerenderMarkdown`), `GroupInfo`
  (`suggestionDatabase/groupInfo.ts`), `isRequiredArgument`
  (`suggestionDatabase/argument.ts`), `groupColorVar`/`groupColorStyle`/
  `groupColor` (`project-view/util/groupColors.ts`), the icon rule
  (`project-view/util/entryIcon.ts`) and `ProjectPath.key()`'s rule
  (`project-view/util/projectPathKey.ts`) and `CopiedNode`
  (`GraphEditor/copiedNode.ts`, for `exampleToNodes`, which parses with the WASM
  parser: `vitest.config.ts` loads it with `vite-plugin-wasm`, told it is SSR).
- `tsconfig.json` is not composite (the GUI files reached through the aliases
  are not in its `include`) and uses the `source` export condition;
  `vitest.config.ts` restates the GUI's three aliases rather than importing the
  GUI's Vite config. A typecheck that starts reaching a `.vue` file or
  `suggestionDatabase/index.ts` means a GUI module pulled in too much: move the
  type it needs, as `GroupInfo` was.
- Generated text is never formatted or committed; `.prettierignore` and
  `eslint.config.mjs` skip it.

## The example check

`check-examples -- --dist <dist>` (`<dist>` is the engine package, the directory
with `bin/` and `lib/`, e.g.
`built-distribution/enso-engine-0.0.0-dev-windows-amd64/enso-0.0.0-dev`) takes
every example of every function of every standard library, compiles all of them,
runs the self-contained ones and compares what they give with what they state
(#801). There is no list of libraries, so a new one is checked as it is.

- **Public functions** come from the libraries' catalogues.
- **Private functions** (a doc comment marked `private: true`, or a private
  module) are in no catalogue and are read from the sources in the distribution;
  their names end in `(private) <n>`.
- Examples on a type's or a module's own doc comment are not checked.

**When it fails**, each line names the example
(`<module>.<page title> <its number on the page>`) and what is wrong, followed
by the command that runs that one alone:

```bash
corepack pnpm --filter docs-site run check-examples -- --dist <dist> --only 'Standard.Table.Table.Table.sort 4'
```

With `--only` it also prints the module it generated and what that printed
(`--keep` leaves the whole project on disk). A doc fix shows only after the
catalogue is rebuilt (`sbt buildEngineDistribution`, seconds when only docs
changed). Fix the example. If it cannot be fixed, add it to
`exampleExceptions.ts` with a reason and one of:

- `notRun` (`network`, `files`, `process`, `database`): it reaches outside the
  process. It is compiled and not run. `SIDE_EFFECTS` in `examples.ts` finds
  these by what the code calls, and refuses to run one that has no entry. A new
  way of reaching outside needs a pattern there.
- `fails: '<part of the message>'`: it does not compile or does not run, on
  purpose (it shows an error; it works on a `table` the reader has) or because
  of a bug.
- `differs: true`: it runs and does not give what it states.

An entry that is no longer needed (the example passes, fails otherwise, reaches
nothing outside, or is gone) fails the check, so the list only shrinks by
itself. Entries name examples by number: adding an example above another
renumbers it, and the check says which entries to move.

How it works:

- **Extraction** (`examples.ts`) reads the doc comments from the distribution's
  catalogues (and the private ones from the sources), splits each example into
  its top-level statements with the IDE's parser, and makes **one module per
  example**, so that one example's imports cannot cover for another's:
  `from Standard.Base import all` (and `Standard.Table` or `Standard.Database`
  where it is used), the imports pasting the example would add (public types it
  names, of those libraries and of its own), its own `import` lines, and its
  body as a method. Anything else an example needs it must import itself: an
  extension method's library (`from Standard.Test import all`), as pasting adds
  nothing for it.
- **One engine launch** compiles every module and runs the ones to run. An
  example that does not compile, or that ends the run, is reported and left out,
  and the rest run again (today two launches).
- **What an example states** (`results.ts`): the line after its code fence, with
  the value indented four or more columns under it. One example, one result, and
  nothing about it in the code.

  ````
  ```
        date = Date.new 2020 12 23
  ```

  Returns a Date

        2020-12-23
  ````

  - `Returns a Date`, `Returns an Integer`, …: the public type name and its
    article. A `Text` value is written as code writes it (`"Hello"`; single
    quotes only where it needs their escapes, `'a b'`; the check takes either),
    a table as a Markdown table (at most about ten rows; shorten the input, not
    the result; a `|` in a cell is `\|`). `Returns Nothing` stands alone.
  - `Returns a Date, such as`: a value that differs from run to run (today,
    random, a path). It is run and only its type is compared.
  - `Returns an error`: then its message or its type's name. A thrown panic
    matches too.
  - `Prints …` or `Writes …`: nothing to return; one line saying what it does,
    with what is printed in backticks (``Prints `helloworld`.``).
  - The value may be left out where it tells a reader nothing (an image) or
    cannot be known (an example that reaches the network).

  Every example of a public function needs one of these unless it is in the
  exceptions list; one in the list should still state its result when it can be
  known. A result in a comment of the code (`# →`, `# =>`) is refused, private
  functions included. The style gate (`resultViolations` in `style.ts`) checks
  the same two rules from the catalogues, with no engine. Examples on a type's
  or module's doc comment follow the same format, but nothing checks them.

- An example with no code at all (only a comment) fails.
- **Comparison:** the type must be the value's, and the stated value must equal
  the value's `to_text`, `to_display_text` or `pretty` (a `Text` in either
  quotes). Numbers are compared as numbers, tables row by row, cells without
  their quotes. An error value or a panic nothing states is a failure.
- The JVM runs in UTC with US English, so a result does not depend on the
  machine. No `-ea`: the examples are not tests of the engine.

**Compiled is not checked:** compiling finds syntax errors, missing imports and
unknown names, not a misspelt method or constructor. An example that is only
compiled (`notRun`, or `fails` on a name the reader has) is to be read against
the source when it changes.

**Cost:** 1370 examples in about 30 s on 32 cores, and about two minutes pinned
to four cores of a loaded machine (`taskset -c 0-3`). The 1108 of Base and Table
alone took 23 s on a CI runner.

## The golden page

`generator/fixtures/golden/Table.filter.mdx` is a reviewed expectation, not a
snapshot. After a deliberate change to the page layout, regenerate it with a
throw-away script under `generator/fixtures/golden/` (run from `docs-site/` with
`corepack pnpm exec vite-node --config vitest.config.ts <script>`) that does
what `pages.test.ts`'s golden test does and writes the result, then read the
diff before committing. Fix the generator, not the file.

## Measurements (the full reference, 2026-11-05)

From the catalogues of develop run 41928058656 (2026.1.1-dev):

- **Pages:** 3244 function pages (`N`), 35 conversions (listed on their target
  types), 18 libraries with a catalogue; `Standard.Database_Test_Suite` and
  `Standard.Visualization` have none (`catalogue: false`). 785 function pages
  have no documentation (mostly getters); no unknown icons; 81 type names have
  no page (private or builtin types). The floor `MIN_FUNCTION_PAGES` is 2500.
- **Build:** Linux (WSL, 32 cores): 3 min 43 s wall, peak RSS 7.7 GiB, under the
  20-minute and 10 GB limits, so no fallback is on (`@docusaurus/faster` and
  per-library docs instances were not needed). Windows: 216 s. The output is
  about 310 MB.
- **CI (`ubuntu-latest`, 4 vCPU, 16 GB, 2026-11-05):** the build step takes 5 to
  6 minutes (324 s in the engine checks, 317 s and 362 s in `docs-site.yml`)
  with a peak RSS of 5.8 GiB under the 8 GB heap limit, so the 32-core numbers
  above are the upper bound and no fallback is needed. The whole job is about
  7.5 minutes (`timeout-minutes: 30`); with `static-checks` and the WASM build
  it is the same.
- **Search index:** `search-index.json` is 13.2 MB, 2.3 MB gzipped, under the 5
  MB limit, so one index serves the whole site (no `searchContextByPaths`).
- **Dotted paths, local half:** `serve` redirects `…/Table.filter` to
  `…/Table.filter/` and serves the page. The GitHub Pages half is checked after
  the first deploy (plan PR 3).
- **Results:** the indented value under "Returns …" is a code block to the
  Markdown parser. A block made only of `| … |` rows becomes a table, on the
  site (`mdx.ts`) and in the IDE's help panel (`resultTables.ts`); any other is
  drawn as a result box, apart from the code (`.enso-result` in `custom.css`;
  `cm-exampleResult` in the IDE).
- **Case collisions:** 30 pairs, handled by `CaseSafeDirs` (see Gotchas).
- **Accessibility:** the axe, keyboard and touch tests pass on the fixture build
  and on the real `Table.filter` and `Table` pages, in both modes.

## Gotchas

- **No `"type": "module"` in `package.json`.** With it webpack treats
  `.docusaurus/registry.js` as strict ESM and the server build fails with
  `require.resolveWeak is not a function`.
- **`serve` is `scripts/serve.mts`, not `docusaurus serve`.** Docusaurus's
  static handler (`serve-handler`) takes a folder with a dot in its name
  (`Table.filter/`) for a file and answers 404, and every function page is one.
  Ours behaves like GitHub Pages: a folder is served by its `index.html`, and a
  folder asked for without its slash is redirected to it.
- **Paths that differ only in case.** The reference has about thirty (a
  constructor `Name` and a getter `name`, a module `Read` and a function
  `read`). URLs keep both; `CaseSafeDirs` (`model.ts`) gives the later spelling
  of a folder the name `<name>~<n>` so the generated files stay apart on Windows
  and macOS. The Docusaurus build output is still written at the URL paths, so a
  build of the full reference on a case-insensitive file system keeps only one
  page of each pair: build it on Linux (CI does).
- **`vite-node` 3.2.4, not 3.0.3.** 3.0.3 against the repository's Vite 7 fails
  with `__vite_ssr_exportName__ is not defined`.
- **`hoist=false`** (`.npmrc`): every package reached must be declared. No
  package had to be added for Docusaurus. `@mdx-js/mdx` and `remark-gfm` (the
  versions Docusaurus uses) and `@types/react-dom` are dev dependencies for
  `mdxRender.test.ts`, which compiles and renders generated MDX. pnpm 12 also
  asks for a decision on every build script: `core-js` is `false` in
  `pnpm-workspace.yaml`'s `allowBuilds`.
- **MDX escaping** (`mdx.ts`): text escapes `{ } < >`; a Markdown backslash
  escape is kept (`\{`) or made an entity (`\<`), never escaped again; a result
  table's rows are escaped outside their code spans; a block starting with
  `import`/`export` gets its first letter as an entity. `mdxRender.test.ts`
  holds the adversarial cases; add one there for any new path from doc text to
  MDX.
- **Default values are shown as the catalogue gives them.** The engine renders a
  prefix application with its arguments first (`Missing_Argument."column".throw`
  for `Missing_Argument.throw "column"`), #582. The generator does not rewrite
  them.
- **Return types come from the catalogue**, which gives `Any` for a function
  declared `-> Table & Any ! …` (`Table.filter`), so its node says "Returns
  Any".
