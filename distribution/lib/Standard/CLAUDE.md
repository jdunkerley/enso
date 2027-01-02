# Standard Library

The Enso standard library sources, shipped as-is with every release. One
directory per namespace/module. Versioned under `<Module>/0.0.0-dev/` (a
placeholder that the release pipeline rewrites).

Every library has a `CLAUDE.md` at `<Library>/0.0.0-dev/CLAUDE.md` documenting
its public API, common usage, and library-specific pitfalls. The local Claude
agent (see `app/electron-client/CLAUDE.md`) reads this file plus `Base`'s and
`Table`'s at session start; **before using functionality from any other library,
Read that library's `CLAUDE.md` first**. Per-library files focus on
library-specific surface only — the universal conventions below are not repeated
there.

## Library index

- `Base/` — Core types, I/O, HTTP, errors, file system, datetime, Enso Cloud
  integration. Every other library imports from `Base`.
- `Table/` — Columnar in-memory and database-backed table operations.
- `Database/` — Generic SQL abstractions (`DB_Table`) and the Postgres-family
  dialect base; backends below ship in their own libraries.
- `Postgres/` — PostgreSQL backend.
- `SQLite/` — SQLite backend (in-memory or file) and the `.db` file format.
- `DuckDB/` — In-process analytical SQL backend (in-memory or `.duckdb` file).
- `Snowflake/` — Snowflake cloud data warehouse backend.
- `Microsoft/` — SQL Server / Azure SQL backend, plus OneDrive and Azure Blob.
- `Generic_JDBC/` — Bridge for any other JDBC driver (in-memory results, not
  deferred).
- `AWS/` — S3, Redshift, SES.
- `Google/` — Sheets, Analytics, Google credentials.
- `Google_Api/` — **Deprecated** placeholder; use `Google` instead.
- `Saas/` — Salesforce, Strava, SMTP email.
- `Tableau/` — Tableau Hyper extract (`.hyper`) read/write.
- `EDI/` — ANSI X12 EDI reading (`EDI_Format`, `EDI_Definition`), `.edi` and
  `.822` files.
- `Fixed_Width/` — fixed-width text reading (`Fixed_Width_Format`).
- `Excel/` — Excel workbook reading and writing (`Excel_Format`,
  `Excel_Workbook`, `Excel_Range`), `.xlsx`, `.xls` and `.xlsb`.
- `YXDB/` — Alteryx `.yxdb` reading (`YXDB_Format`), including spatial to
  GeoJSON conversion.
- `XML/` — XML documents (`XML_Document`, `XML_Element`, XPath), the `.xml` file
  format, and `Table.to_xml`.
- `Image/` — Image read/write and arithmetic via OpenCV.
- `Geo/` — Latitude/longitude, distance, GeoJSON to table.
- `Examples/` — Sample data referenced by `## Examples` doc blocks.
- `Test/` — Testing framework used in `test/` projects.
- `Database_Test_Suite/` — The conformance suite database backends run against
  themselves (test-only; `catalogue: false`).
- `Visualization/` — IDE-only visualisation preprocessors and the data types
  other libraries convert to (`Viz_Table`, `SQL_Viz`, `Viz_Cell`). Its data
  types depend only on `Base`; the whole library imports only `Standard.Base`
  (`Table` and `Database` import it, never the reverse). **Do not import in user
  code.**

## Universal conventions

These rules apply to **every** library; per-library CLAUDE.mds do not repeat
them.

### Doc blocks (`## `)

Every public entity (type, constructor, method, function) is preceded by a `## `
doc block. Doc blocks carry:

- **Description** — written for users; states what the entity does.
- `## Arguments` — one bullet per argument explaining its role; argument types
  appear in the type signature, not in these bullets.
- `## Examples` — runnable snippets, each prefaced by a sentence describing what
  it shows. **These are the authoritative usage reference.**
- `## ---` metadata block (appears before the description on flagged entries):
  `private: true`, `advanced: true`, `group: "..."`, `icon: "..."`. `macros:`
  lists search shortcuts of the entry itself (`- sqlite: details=...`: typing
  `sqlite` offers the entry with that code appended). A library adds shortcuts
  to a component of **another** library with `macro_for:`, on one of its own
  documented entries, so the core names no extension:
  `macro_for: [{target: Standard.Base.Data.read, macros: [{excel: format=..Workbook}]}]`
  (written as a YAML block list). The target is the entry's qualified name; the
  IDE adds the contributing entry's import when the shortcut is accepted. On a
  clash the target's own macro wins, then the library that sorts first.

When unsure of a method's name, signature, or correct call shape, `Read` the
source file and consult its doc block. Inventing names is the dominant failure
mode.

### Public vs. private

Generated code uses only the public API:

- **Public** = everything re-exported from `<Library>/src/Main.enso`.
- `src/Internal/` is **private**. Never import from it. Internal helpers can
  change shape between releases.
- Any entity with `private: true` in its `## ---` metadata block is private.
- Any module whose first non-blank source line is `private` is a private module
  — do not import.
- `@Builtin_Method` marks internal builtins; call the public wrapper.
- A helper that several standard libraries share lives in `Standard.Base` under
  `src/Internal/` as a module that is **not** `private` (so other libraries can
  import it) whose entities carry `private: true` (so the component browser and
  the catalogue skip them), e.g. `Standard.Base.Internal.Telemetry`. Libraries
  other than the standard ones must not import it.

### Library layout

Every library follows the same shape:

```
<Library>/0.0.0-dev/
├── package.yaml          # name, version, component groups, SPI registrations
├── src/
│   ├── Main.enso         # re-exports the public API (only these names are stable)
│   ├── Internal/         # private helpers; do not import
│   └── ...               # one .enso file per top-level entity, plus subdirs
├── docs/                 # human-facing documentation
├── data/                 # sample data shipped with the library
├── polyglot-sources/     # additional polyglot assets (rare)
└── THIRD-PARTY           # license notices for transitive third-party deps
```

A built distribution also has a generated `catalogue.json` next to each
`package.yaml` (`enso --compile` writes it; the IDE offers the library's
components from it before the library is imported). It is git-ignored: never
write or commit one here. A library internal to the IDE declares
`catalogue: false` in its `package.yaml` (Visualization does), and gets none.

Per-library `Layout` sections describe only the library-specific subdirs and
notable files, not these universal entries.

### Cross-library pitfalls

Patterns that come up in more than one library:

- **A list with an error in it is that error** (`[1, x]` when `x` is one): as it
  is in a library's own code, in a `Map_Error` with the index of the item in a
  user's. To hold an error in a list on purpose, a library or a test can make it
  over an `Array_Proxy`, which is private: not in a user's code. See Note [Whose
  List Has The Error] in the engine's `SequenceLiteralNode`.
- **Credentials.** Connectors that take credentials accept
  `Enso_Secret.get "name"` (Enso Cloud secret) — prefer that over literal
  keys/passwords.
- **Writing local files.** A project may have no `data` folder yet, and a write
  into `enso_project.data` creates it. `File.with_output_stream`, `copy_to` and
  `move_to` do that; a library that writes a local file another way (a Java
  writer, a database export) calls
  `Standard.Base.Internal.Project_Data_Folder.ensure_data_folder file` first.
- **Connection lifecycle.** Call `.close` on database/file connections in
  long-running workflows; do not rely on GC finalisers.
- **Float equality.** Floating-point columns/values will not compare cleanly in
  `filter`/`sort`/`aggregate` — match on integers or use a tolerance.
- **Deferred vs in-memory.** `Standard.Database` returns deferred `DB_Table` (a
  query plan, not data); call `.read` to materialise. In-memory `Standard.Table`
  and `DB_Table` don't interop without an explicit boundary (`.read` or
  `.select_into_database_table`).
- **Visualisation.** Base knows nothing about visualisation. A library makes its
  values drawable by a conversion to a Visualization data type (`Viz_Table`,
  `SQL_Viz`, `Viz_Cell`), defined in the module of its **public** type.
- **Autoscope (`..Constructor`).** Only resolves when the parameter's expected
  type is a single type. For union-typed parameters (e.g.
  `Filter_Condition | Text`) use the qualified `Type.Constructor` form.

## How Enso source links to Java helpers

Libraries call into `std-bits/<library>/` via `Polyglot.import <class>` — host
interop. There is **no compile-time check** across the boundary: a rename in
`std-bits` silently breaks the Enso source until a test catches it. Always run
`test/<Library>_Tests` when touching either side.

## Component groups

`package.yaml` declares `component-groups` — the palette the GUI shows to users.
Colors are `oklch(...)` triples. Adding a new function doesn't automatically
expose it in the palette; register it under a group or exposure is
dev-tooling-only.

## Service Provider Interfaces (SPI)

`package.yaml` also lists SPIs the library provides. This is how we add new file
formats, data links, email providers, etc. without modifying `Base`. Pattern:

```
services:
  - provides: Standard.Base.System.File_Format.File_Format_SPI
    with: Standard.XML.XML_Format.XML_Format
```

`Meta.lookup_services` finds the providers of every installed library, imported
or not (a library is loaded when its provider is first resolved), so a new
backend or format shows in the dropdowns without an import.

A format dropdown builds its options with `File_Format.dropdown_options`, which
gives each registered format's options `requires` (the format type's qualified
name) and `patterns` (its `get_name_patterns`). The IDE adds the format's
library import from them when the user picks the format, or picks a file the
format reads (#489). `Choice.Option` emits both in its JSON only when set.

## Public types

A library outside the core set (Base, Table, Database, Visualization, Test)
lists in `package.yaml`'s `public-types:` the capitalised names its `Main.enso`
exports. The IDE uses the list to add an import for a library the engine has not
loaded; `tools/ci/check-workflows.mjs` (`checkPublicTypes`) fails when it
differs from `Main.enso`, or when an exported type's doc comment says
`private: true` (it would have no help). So that the check can read them, such a
`Main.enso` exports each name explicitly, one export per line: no `export all`,
and no list split over several lines.

## Components that write

Every component that changes something outside Enso takes
`write_operation:Boolean=True` as its **last** argument. `True` writes only
while writing is enabled (an error or a dry run in design mode). `False` says
that it is safe to run on every change, so it writes for real, each time.

- Wrap the body on the signature line, never with a check of your own:
  `save self path write_operation:Boolean=True = Context.Output.with_write_operation write_operation [path] <|`.
- The vector is what the write is made of: where one of them carries the warning
  of a dry run, nothing is written. A method does not see the warnings on its
  `self` (the engine takes them off), so a database table and a file pass
  `dry_run_marker` for themselves. What was read into memory from a dry run, or
  with `..In_Design_Mode`, is not detected and is written as it is, which the
  help says: a mark on the table would be lost by the next operation on it.
- A lazy argument must not be evaluated inside the wrapper: wrap only the write
  (`Snowflake_Connection.get_from_stage`).
- The help has the one sentence about `write_operation`, then how the component
  repeats. Functions that always need Write say so.
- `tools/ci/check-write-operation.mjs` (Workflow Lint) checks all of this; add a
  new component that writes to its `REQUIRED` list.

## Versions

`0.0.0-dev` is rewritten at release time (see
`distribution/edition.template.yaml`). Do not hardcode version strings elsewhere
in the library.

## Style

- One top-level type or function per `src/<Thing>.enso` file.
- Internal helpers go under `src/Internal/` and are not re-exported.
- Each library exports its public API from `Main.enso`.
- Follow
  [Style-Guide-Enso](https://github.com/jdunkerley/enso/wiki/Style-Guide-Enso).
