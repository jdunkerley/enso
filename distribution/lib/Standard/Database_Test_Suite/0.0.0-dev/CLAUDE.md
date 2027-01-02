# Standard.Database_Test_Suite

The conformance suite every database backend runs against itself: the shared
table operations (`Common_Table_Operations`), the database specs
(`Database/Common`, `Upload_Spec`, `Transaction_Spec`, `IR_Spec`) and their
helpers. A test library: `catalogue: false`, so the component browser never
offers it, and it is in the engine distribution but not in the IDE installer
(`EngineBundle.librariesNotBundled`).

**Today the suite resolves only in a source build of this repository** (the
`built-distribution/…/lib/Standard/Database_Test_Suite` that
`buildEngineDistribution` makes). A project outside the repository cannot
`import Standard.Database_Test_Suite` yet: the edition names the suite in the
`release` repository, and the release does not publish that repository. Making
it downloadable is tracked in
[#502](https://github.com/jdunkerley/enso/issues/502).

## Main entry points

- `Database_Test_Suite.add_specs suite_builder backend` — adds the parts of the
  suite `backend` runs and returns their `Test_Setup`.
- `Backend.Value name connect …` — a database backend; `Backend.In_Memory` is
  the in-memory table (`Table_Tests` runs it; `SQLite_Tests` and
  `Postgres_Tests` run theirs).
- `Known_Issue` — the closed set of known failures the shared specs know about,
  each with its issue.
- `Pending` — an open entry, by group (and optionally spec) name, for a backend
  to mark its own pending (`Backend.Value`'s `extra_pending`).
- `Test_Setup` — what `add_specs` returns, for a backend's own specs.
- `Suite_Part` — `Common`, `Table_Operations`, `Upload`, `IR`, `Transactions`,
  `Comparison`.
- `Known_Difference`, `Known_Differences.of "DuckDB"` — what a database gives
  differently from memory ("Comparison with memory", below).
- `Util`, `Common_Table_Operations.Util`, `Database.Helpers.Name_Generator`,
  `Database.JSON_Table_Data` — helpers for a backend's own specs.

## Layout

- `src/Internal/Setups.enso` — the setups `add_specs` derives from a `Backend`.
- `data/data.csv` — the table the aggregate specs read
  (`Database_Test_Suite.data_directory`).
- `std-bits/database-test-suite/` — `ExplodingStorage`, for `Upload_Spec`, and
  the engine interrupts of `Transaction_Spec`.
- `src/Comparison/` — the comparison with memory: `Comparison_Cases` (the
  cases), `Standard_Data` (their tables), `Known_Differences` (the list),
  `Comparison_Spec` (the runner).
- `src/Common_Table_Operations/Same_As_In_Memory_Spec.enso` — details the
  comparison has no case for, with the expected values written out: special
  characters in each form of `text_replace`, the ends of months, constants in a
  group's key. What one case can show goes to the comparison instead.

## Comparison with memory

A case is a table and an operation. It runs on the in-memory table and in the
database, and both must give the same names and types of columns, rows and kinds
of warnings. A type is compared without its size, and the order of the rows only
if the case is `ordered`. **Every operation that a database learns gets a
case**: one line in the group of its table and feature in
`Comparison_Cases.enso`.

```
cases.formula "[i] + [j]"
cases.column "f rounded half to even" (t-> t.at "f" . round 0 ..Bankers)
cases.table "sort by text" (t-> t.sort ["g", "id"]) ordered=True
```

- A difference that stays is listed in `Known_Differences.enso`, with the case,
  the databases, the reason and what each side has. A failing case prints the
  line to add. A reason that starts with `bug` is one to fix.
- **A case that is listed and does not differ any more fails**, and so does one
  that differs in another way: whoever fixes a bug takes its line out.
- A feature that the dialect denies may be refused, without a line in the list;
  if the operation works, its result is compared. Any other refusal is listed
  (`Known_Difference.refused`). A feature that a dialect claims needs a case
  that works.
- The cases of `clock_changes` run only where the computer's time zone is
  London's, so not in CI. To run all others as CI does, set
  `JAVA_TOOL_OPTIONS=-Duser.timezone=UTC`.
- Add a value to `Standard_Data` at the end of a column: the list names rows by
  their `id`. Sorted results are listed as a whole, and change with it.
- What needs no server at all (that every method is there, that every dialect
  answers each feature and flag) is checked for all six dialects by
  `test/Table_Internal_Tests` (`Dialect_Contract_Spec`).

## Pitfalls

- A spec never reads the backend's name or group prefix to decide anything: it
  asks the setup (`flagged`, `is_feature_supported`, `is_operation_supported`,
  `is_aggregate_supported`) or `setup.has_known_issue`.
  `tools/ci/check-workflows.mjs` (`checkSuiteIgnoresBackendNames`) fails
  otherwise.
- A new `Dialect_Flag` is answered by every dialect in this repository: their
  `case` has no default, so a missing branch panics at run time. A dialect
  outside it should end its `flagged` with `_ -> False` (or the safe answer), so
  that a flag added later does not panic. The suite guards against it: a dialect
  that panics with `Inexhaustive_Pattern_Match` for a flag is taken to answer
  `False` (`Setups.flag_answer`).
- A group or spec name given to `extra_pending` is compared exactly, and an
  entry that matches nothing fails a test (`extra_pending entries`), so a typo
  cannot silently do nothing; `Suite_Builder.with_pending_override` in
  `Standard.Test` is what applies it.
- `enso_project` in the suite names the project that runs it, not the suite: the
  suite's own files are reached through `Database_Test_Suite.data_directory`
  (`Project_Description.new Standard.Database_Test_Suite.Main`).
- The suite imports no test project (`enso_dev.*`) and writes no file into
  itself: it uses `File.create_temporary_file`.

## Testing a database backend

A backend's test project runs the suite against itself with a `Backend`
descriptor; `test/DuckDB_Tests/src/DuckDB_Spec.enso` is a small one.

1. **A project.** `test/<Backend>_Tests/package.yaml` (`namespace: enso_dev`,
   `prefer-local-libraries: true`) and `src/Main.enso` calling your specs.
   Outside this repository this is not possible yet: no published edition has
   `Standard.Database_Test_Suite` (see above, #502).
2. **The descriptor.** `connect` opens a new connection (called with `Nothing`);
   `name` gives the groups' prefix. The least that DuckDB needs:

   ```enso
   import Standard.Database_Test_Suite
   from Standard.Database_Test_Suite import Backend, Suite_Part

   duckdb_backend =
       Backend.Value "DuckDB In-Memory" (_ -> Database.connect DuckDB.In_Memory) temporary_tables=False parts=[Suite_Part.Common, Suite_Part.Table_Operations]

   add_specs suite_builder =
       Database_Test_Suite.add_specs suite_builder duckdb_backend
   ```

   The defaults run every part (`Suite_Part.all`) with temporary tables and the
   advanced edge cases; `temporary_tables=False`, `persistent_connections=False`
   (a new connection sees nothing of an earlier one),
   `run_advanced_edge_cases=False` (remote and slow databases;
   `ENSO_ADVANCED_EDGE_CASE_TESTS` still runs them), `parts=[…]` and
   `is_integer_type=…` change them.

3. **Capabilities.** What the suite runs follows your dialect: its
   `is_feature_supported` (`Feature`), `flagged` (`Dialect_Flag`),
   `is_operation_supported` and `check_aggregate_support`. A spec that fails
   because the backend genuinely behaves differently is a dialect answer, not a
   test change.
4. **Known issues.** A spec that fails because of a bug in your backend has two
   routes.
   - _A `Known_Issue`, upstream._ Add a constructor to `Known_Issue` with its
     `description` and `issue_url`, make the spec ask `setup.has_known_issue`
     (or use `setup.pending_for`), and put it in your backend's
     `known_failures`. This is for an issue the shared specs know about, so it
     is a change to this library. A misspelt issue fails with `No_Such_Method`
     when the descriptor is used (it is a run time error, not a compile error).
   - _`extra_pending`, in your own backend._ List
     `Pending.Value "<group>" reason="…" url="…"` (plus `spec="<spec>"` for one
     spec) in `extra_pending`, and change nothing in the suite. The group name
     is the one in the test report without your `[Name] ` prefix (a name with
     the prefix also matches), and the spec name is the spec's text; both are
     compared exactly, and no group is matched by a part of a name. Without a
     `spec`, the whole group is pending. A reason or url you give replaces the
     group's own `pending`. An entry that matches no group or spec (a typo, or a
     group your `parts` or dialect do not run) adds an `extra_pending entries`
     group whose spec fails, naming the entry.
5. **Your own specs.** Take the `setup` that `add_specs` returns: it has the
   shared connection (`setup.default_connection.get`), `table_builder`,
   `light_table_builder`, `materialize` and the capability questions. The
   helpers `Util`, `Common_Table_Operations.Util` and
   `Database.Helpers.Name_Generator` are for you too.
6. **No server, no failure.** When the database is not configured, register one
   pending group instead of calling `add_specs`, as
   `test/Postgres_Tests/src/Postgres_Spec.enso` does
   (`suite_builder.group "[PostgreSQL] Database tests" pending=message (_-> Nothing)`).
7. **In this repository**, add the project to `tools/ci/stdlib-test-map.yaml`
   (`node tools/ci/check-workflows.mjs` says what is missing); a backend that
   needs a server in CI gets a shard with `needs:`.
