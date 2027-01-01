# std-bits

Java helper libraries that the **Enso standard library** calls via host interop.
Each subdir mirrors a standard-library module name.

## Modules

- `base/` — `Standard.Base`. Helpers for file I/O, HTTP, datetime, regex,
  numeric, text. The biggest and most churn-heavy.
- `table/` — `Standard.Table`. Columnar data operations (joins, aggregations,
  parsers).
- `database/` — `Standard.Database`. JDBC plumbing used by `Generic_JDBC`,
  Postgres, etc.
- `database-test-suite/` — `Standard.Database_Test_Suite`: `ExplodingStorage`,
  for its upload specs.
- `postgres/` — `Standard.Postgres`. The `postgresql` JDBC driver; no Java of
  its own.
- `edi/` — `Standard.EDI`. `EDIReader`, the ANSI X12 segment parser (JDK only).
- `fixed-width/` — `Standard.Fixed_Width`. `FixedWidthReader` and its problem
  classes (`org.enso.fixed_width`).
- `excel/` — `Standard.Excel`. The Excel readers and writer (`org.enso.excel`)
  and the Apache POI libraries.
- `yxdb/` — `Standard.YXDB`. `YXDBReader` (`org.enso.yxdb`) and the `yxdb-java`
  library.
- `geo/` — `Standard.Geo`. The calculations of the `st_*` functions in memory
  (`org.enso.geo`), with the JTS and GeographicLib libraries.
- `sqlite/` — `Standard.SQLite`. Enso's own functions for SQL
  (`org.enso.sqlite`), and the `sqlite-jdbc` driver with its native library.
- `aws/`, `google/`, `microsoft/`, `snowflake/`, `tableau/`, `duckdb/`, `saas/`
  — SDK integrations.
- `image/` — OpenCV-backed image helpers (pair with `lib/java/opencv-wrapper`).
- `benchmarks/` — Benchmark harness helpers used by
  `engine/runtime-benchmarks/`.
- `tests/` — Shared test utilities reused by `test/*_Tests`. Its Java tests run
  under `sbt test`; `SecretsCrossLanguageTest` also needs `node` (the version in
  `.node-version`), to run the app's secrets store from source
  (`app/project-manager-shim/src/localSecrets`) beside the engine's. A change to
  that store alone does not start the engine checks, so run it by hand then.

## How Enso calls it

The standard library uses Enso's polyglot-Java host interop (`Polyglot.import`)
to reach these classes at runtime. Adding a method here makes it immediately
callable from the matching `distribution/lib/Standard/<Module>/` sources — no
Truffle wiring required. To call these, use `polyglot java import ` syntax.

## Shape

- Plain Java modules (JPMS). Some use `module-info.java`.
- No Truffle / Graal imports allowed — these are pure host-side libraries.
- Keep APIs small and typed — the Enso side calls them by name, so refactoring
  here is expensive.

## Changing an API

A rename or signature change silently breaks the standard library (no
compile-time check across the host/polyglot boundary). Always grep the matching
`distribution/lib/Standard/<Module>/` directory for callers, and run the
matching `test/<Module>_Tests` suite before merging.

## Test

Each subdir ships a matching test project under `test/` (e.g. `Base_Tests`,
`Table_Tests`). Run with
`sbt 'runEngineDistribution --run test/<Module>_Tests'`.
