# test/

Enso-language test suites. Each subdir is an **Enso project** (has its own
`package.yaml`) that exercises a specific standard-library module or
cross-cutting concern.

## Layout

One directory per suite, typically:

```
<Module>_Tests/
├── package.yaml
├── src/
│   └── Main.enso      # test entry point
└── data/              # fixtures (optional)
```

## Suites

- `Base_Tests/`, `Base_Internal_Tests/` — `Standard.Base`. Requires
  `http-test-helper/` running (see `Base_Tests/README.md`).
- `Table_Tests/`, `Table_Internal_Tests/` — `Standard.Table`, and the shared
  suite against the in-memory table. `Table_Internal_Tests` runs with
  `--disable-private-check`, and checks without a server what every database
  dialect must have (`Dialect_Contract_Spec`).
- `SQLite_Tests/`, `Postgres_Tests/` — the SQLite and PostgreSQL backends: the
  shared suite and their own specs. `Postgres_Tests` needs a server
  (`README.md`), and holds the library discovery spec, which needs none.
- `AWS_Tests/`, `Snowflake_Tests/`, `Microsoft_Tests/`, `Google_Test/`,
  `Tableau_Tests/`, `DuckDB_Tests/`, `Generic_JDBC_Tests/`, `Cloud_Tests/`,
  `Saas_Tests/` — provider suites. Most need live credentials via env vars.
- Database backends run `Standard.Database_Test_Suite` with a `Backend`
  descriptor; see that library's `CLAUDE.md`.
- `Geo_Tests/`, `Image_Tests/` — media suites.
- `EDI_Tests/` — `Standard.EDI`: reading `.822`/`.edi` files with the default,
  raw and custom definitions.
- `Format_Discovery_Tests/` — imports only Base and Table, and checks that
  `Data.read` finds the `.822`, `.yxdb` and `.xlsx` formats of the extension
  libraries without an import (`loads` in `tools/ci/stdlib-test-map.yaml`).
- `Fixed_Width_Tests/` — `Standard.Fixed_Width`: reading fixed-width text files.
- `YXDB_Tests/` — `Standard.YXDB`: reading `.yxdb` files and spatial to GeoJSON.
- `Excel_Tests/` — `Standard.Excel`: reading and writing `.xlsx`, `.xls` and
  `.xlsb` workbooks, ranges and sheets.
- `XML_Tests/` — `Standard.XML`: parsing, XPath, writing, `Table.to_xml`, the
  table conversions and the Table visualisation of XML values.
- `Examples_Tests/` — runs the `Standard.Examples` workflows and asserts their
  outputs.
- `Visualization_Tests/` — exercises the visualization builtins.
- `Test_Tests/` — the testing framework tests itself.
- `Benchmarks/` — standard-library microbenchmarks.
- `Helpers/` — shared fixture utilities imported by the other suites.

## Running

```
# single suite
sbt 'runEngineDistribution --run test/Base_Tests'

# with env
sbt 'runEngineDistribution --env KEY=VAL --run test/Base_Tests'
```

Some suites require external services (databases, cloud credentials). Their
READMEs list what's needed. Expect most providers to gate on environment
variables — skipped tests are visible in the report, not silently dropped.

## Adding tests

1. Import the relevant `Standard.*` module and `from Standard.Test import all`.
2. In the spec file, define `add_specs suite_builder` and declare a group with
   `suite_builder.group "Name" group_builder->`.
3. Add each test with `group_builder.specify "does x" <| ...`, using assertions
   such as `should_equal`, `should_be_true` and `Test.expect_panic_with`.
4. Register the spec in the project's `Main.enso`, inside
   `Test.build suite_builder-> ...`, by calling
   `Your_Spec.add_specs suite_builder`. `main filter=Nothing` ends with
   `suite.run_with_filter filter`.
5. A database backend runs the shared suite: see "Testing a database backend" in
   `distribution/lib/Standard/Database_Test_Suite/0.0.0-dev/CLAUDE.md`.

## Changing Java helpers

Every change to `std-bits/<module>/` should run the matching
`test/<Module>_Tests` — the polyglot boundary has no compile-time check.
