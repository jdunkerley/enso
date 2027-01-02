# Standard.Database

SQL abstraction for relational databases. Returns a deferred `DB_Table` (query
plan, not data) that mirrors the in-memory `Table` API; call `.read` to
materialize. Database has no backend of its own: backends (Postgres, SQLite,
DuckDB, Snowflake, SQL Server, …) ship in their own libraries —
`Standard.Postgres`, `Standard.SQLite`, `Standard.DuckDB`, `Standard.Snowflake`,
`Standard.Microsoft`, etc. (Postgres and SQLite are no longer in
`Standard.Database`: `from Standard.Postgres import all`,
`from Standard.SQLite import all`.) The PostgreSQL dialect base that Postgres,
DuckDB and Redshift share stays here, in `Postgres_Family`, with `SSL_Mode` and
`Client_Certificate`.

## Main entry points

- `Database.connect <details>` — open a connection. `<details>` is a backend
  type, e.g. `DuckDB.In_Memory`, `Postgres.Server host port db creds` (from
  `Standard.Postgres`), `SQLServer_Details.SQLServer …`.
- `connection.tables` — list tables in the connection.
- `connection.query "table_name"` — get a deferred `DB_Table` for an existing
  table.
- `connection.query (..Raw_SQL "SELECT …")` — run raw SQL.
- `db_table.read` — materialize a deferred table to in-memory `Table`.
- `db_table.filter`, `.sort`, `.aggregate`, `.join`, `.set`, `.at` — same
  interface as in-memory `Table`; the operations build SQL.
- `db_table.select_into_database_table connection "name"` — bulk-load in-memory
  rows into the database.

## Common usage

```
conn = Database.connect DuckDB.In_Memory

db_table = conn.query "employees"
filtered = db_table.filter 'department' (..Equal "Sales")
in_memory = filtered.read

count = db_table.aggregate ['department'] [..Count]

raw = conn.query (..Raw_SQL "SELECT id, name FROM users WHERE active = true")
```

## Layout

- `src/Connection/` — `Connection`, connection options, credentials.
- `src/DB_Table.enso` — deferred table type.
- `src/DB_Column.enso` — deferred column type.
- `src/SQL_Query.enso` — query construction (`..Table_Name`, `..Raw_SQL`).
- `src/SQL_Statement.enso` — prepared SQL statement.
- `src/Dialect.enso` — dialect dispatch (each backend implements one).
- `src/Postgres_Family/` — the PostgreSQL dialect, type mapping, error mapper
  and encoding helpers that Postgres, DuckDB and Redshift share. Not exported
  from `Main.enso`; other libraries import the modules directly.
- `src/Connection/Connection.enso` — the table-name pickers every backend uses,
  `make_table_name_selector` and `make_table_name_with_schema_selector`, are
  searchable resolvers: with the IDE's search text they ask `tables name_like=…`
  (the text, its `\`, `%` and `_` escaped, between `%`s: the database's own
  match, case-sensitive on DuckDB), without it they list every table. Their
  configuration (`add_custom`, `schema_black_list`) is pre-applied in each
  annotation, as `make_schema_selector`'s `include_any` and Snowflake's
  `make_stage_selector`'s `include_home` are.
- `src/Internal/DB_Table_Implementation.enso` — `DB_Table`'s `Widget_Columns`
  must never query the database: it reads a column's type with
  `SQL_Type_Reference.known`, which is `Nothing` for a type not fetched yet
  (kind `Other`, type name `""`), where `get` would run a query
  (`src/Internal/SQL_Type_Reference.enso`).
- `src/Internal/IR/SQL_IR_Statement.enso` — a statement that changes a table a
  user gave (`update_rows`, `delete_rows`) carries that table's schema
  (`DB_Table.schema_of_trivial_query`): without it, it would change the table of
  the same name in the connection's own schema. `drop_table`, `truncate_table`
  and the uploads take a name, which the database resolves as `query` does.
- `src/Internal/Common/Reshape_Helpers.enso` — `cross_tab` and `transpose`, for
  every dialect that answers yes to `Feature.Reshape`. It is plain SQL, with no
  `PIVOT` or `UNPIVOT`, and adds no operation to a dialect.
  - `cross_tab` queries the names of its columns at once, when it is called, and
    at most 250 of them. Names are made in Enso from the values read, never by a
    cast in the database, by the rule of `CrossTabIndex.java` in memory.
  - It aggregates by group and name with `Aggregate_Helper.build_aggregates`,
    and picks each value with `MAX(CASE …)` around that. So a new aggregate
    works by itself. One that gives 0 for no rows has to be in `_is_count`.
  - A name is compared in the type of its column (`_is_value`): the value read
    from a time without a zone, a `real` or an enum is not equal to it in the
    database.
  - The order of the table is a row number in the innermost query, and the
    result is ordered by the smallest one of its rows. A table with a limit
    keeps its `ORDER BY` there, or each query could take other rows.
  - Inner columns have neutral names: SQLite cannot read a column named `True`
    or `False` from a subquery.
- `src/Internal/Common/Row_Items.enso` — joins each row with its items, through
  one operation of the dialect per kind of item, whose SQL is a join with the
  columns `key` (from 0) and `value` (`SQL_IR_From_Part.Row_Items`).
  `src/Internal/Common/Generate_Rows_Helpers.enso` uses it with `NUMBERS`:
  `generate_rows` for every dialect that answers yes to `Feature.Generate_Rows`.
  - The number of values of a range is calculated from its ends, and each value
    from the start and its key. So nothing is counted one after the other, and
    no query runs first. It divides with `INTEGER_DIV`: a `/` goes through
    floating point numbers, which skip whole numbers beyond 2^53.
  - The rows are ordered by the columns of the primary key, where it has no
    missing values: a row number would number the whole table for the first
    rows. The names of the order columns are made different from those of the
    result (`Reshape_Source.result`), which the user chooses.
  - A missing or negative number of items has to give no row. SQL Server's
    `GENERATE_SERIES` counts down instead, unless it is given the step 1. It
    needs a database of compatibility level 160 (SQL Server 2022).
- `src/Internal/Common/Split_Helpers.enso` — `split_to_…` (`Feature.Split`),
  `tokenize_to_…` and `parse_to_columns` (`Feature.Tokenize`). A dialect gives
  the pieces of a text with the operations listed at `Pieces`; PostgreSQL has
  them as an array, DuckDB as a list, SQLite as JSON from Enso's own functions,
  and SQL Server from `STRING_SPLIT`.
  - Patterns reach a dialect as `Pattern_Reader.portable` writes them, with
    `(?i)` in front to ignore case. SQLite's `$` is Java's `\z`. PostgreSQL
    refuses a pattern that it would read differently, as in `text_replace`, and a
    group inside of a `(?=…)`.
  - SQL Server gets the delimiters as literals: a query may have 2,100
    parameters, and each new column writes them again. A text that is computed
    goes into a subquery first for the same reason.
  - The number of columns is queried once, when the component runs. The columns
    are marked with `Column_From_Data_Metadata`.
  - New columns go into a subquery: in SQL Server each is a query itself, which
    cannot stand inside of an aggregate.
- `src/Internal/Common/Conversion_Helpers.enso` — `cast` and `parse`. A value
  that cannot be converted is `Nothing` where the dialect has
  `Supports_Safe_Conversions` and the operation `SAFE_CAST`, and one query for
  all columns counts such values for the warning. Which texts are a number or a
  date is decided there (`text_pattern`), not by the database. `make_cast`, the
  plain cast, is for where the library itself needs another type.
- `src/Internal/Common/Pattern_Reader.enso` — regular expressions, written so
  that a database reads them like the in-memory table: `\w`, `\d` and `\s` as
  the characters that they are in memory, and no names of groups. In memory
  `regex_match` runs Java's expressions and everything else JavaScript's, whose
  `\s` has more spaces (`portable as_java=True`).
  - PostgreSQL decides once for a whole expression whether it takes as much or
    as little as it can. So `text_replace` refuses a pattern that mixes `*?`
    with `*` or `|` (`_pattern_to_find`). Whether a text matches does not depend
    on it. Of several alternatives (`a|ab`) it takes the longest, and memory the
    first.
  - Its `\y` takes an `é` for a letter, so `\b` is written out.
- **Reads while writing is disabled** may run SQL that writes: a user's raw SQL,
  which some backends also run to learn its columns, or a function or condition
  given as SQL. The SQL built from them is marked
  (`SQL_Statement.holds_user_sql`, set where a raw query and `CUSTOM_SQL` are
  generated and carried by `SQL_Builder`), and only marked statements are run in
  a transaction that is rolled back (`Connection.reading`,
  `Dialect_Flag.Rolls_Back_Reads_In_Design_Mode`; off for Redshift and
  Snowflake). Statements Enso made run as they are. The database is not asked
  for a read-only transaction: PostgreSQL would then refuse reads that work. A
  new path that runs a user's SQL to read needs `reading`; one with an explicit
  `write_operation=False` does not.
- `src/Internal/DB_Viz_Source.enso` — the conversion of `DB_Table` to
  `Viz_Table` and `SQL_Viz`.
- `visualizations/SQL_Query.vue` — the SQL Query view of a `DB_Table` or
  `DB_Column`: the generated SQL pretty-printed with `sql-formatter`, each
  interpolated value coloured by its Enso type, keywords, strings, quoted
  identifiers, numbers and comments coloured with the code editor's palette (a
  small tokenizer in the file; it runs on the formatted text before escaping,
  and never on a value; not handled: MySQL `#` comments, Postgres `E'…'` and
  `$$…$$` strings, hex `0x…` numbers), text selectable and Ctrl+C (Cmd+C on
  macOS) copying it. It is not built with the IDE: the GUI compiles it at run
  time once the library is loaded (it may import only `vue`, `sql-formatter` and
  the IDE's `builtins`; see
  `app/gui/src/project-view/stores/visualization/CLAUDE.md`). Its preprocessor,
  `Standard.Visualization.SQL.Visualization`, and the `SQL_Viz` data type stay
  in Standard.Visualization, because Table converts to `SQL_Viz` and
  Visualization cannot import Database. `DB_Table`'s `default_viz_id`
  (`DB_Table_Implementation`) answers
  `Id.Library "Standard.Database" "SQL Query"` to open it. A node saved with the
  old built-in id `SQL Query` still opens it (`movedVisualizations.ts`).

- An operation that keeps a table's rows (row and group numbers, `offset`,
  `take`) wraps it with `DB_Table.as_ordered_subquery`, not `as_subquery`: a
  database promises an order only by the `ORDER BY` of the outermost query (SQL
  Server ignores one in a subquery).
- `Concatenate` orders its rows inside the function (`CONCAT_IN_ORDER`, for
  PostgreSQL, DuckDB and SQLite), by a row number that `Aggregate_Helper` adds
  to the table. A sorted subquery is not enough: DuckDB puts 400,000 rows
  together in several threads, and the text then began in the middle; SQLite
  reads the rows in the order of a window next to it, as `First` has one.
- A column of a subquery, a union or a literal table is called
  `name_in_subquery name` inside of it (`SQL_IR_Source.enso`), not `name`:
  SQLite cannot read one named `True` or `False` there.

## Things to avoid in generated code

- Assuming all backends support the same SQL — operations that work on one
  backend may fail on another (verify by looking at the backend library's test
  suite).
- Reaching into raw SQL when the high-level API would do — generated SQL is
  dialect-aware, raw SQL is not.

## Where to read more

- `src/Connection/Connection.enso` — connection methods.
- `src/DB_Table.enso` — deferred table operations.
- `distribution/lib/Standard/Database_Test_Suite/` — the same suite runs against
  the in-memory table and every database backend.
- Which aggregates a backend runs is its dialect's `check_aggregate_support`;
  how they behave, its `flagged` answers (`First_Last_Respects_Row_Order`,
  `Reports_Aggregation_Problems`, `Concatenate_Follows_Row_Order`): a new
  `Dialect_Flag` must be answered by every dialect, whose `case` has no default.
- **A new `Feature`** is `False` in Redshift and Snowflake, whose
  `is_feature_supported` ends with `_ -> False`: nobody can try it there, as CI
  has no server of theirs. The other dialects answer it, and it needs a case in
  the test suite's `Comparison_Cases` and, where one of them denies it, an
  operation in `Dialect_Contract_Spec` (`test/Table_Internal_Tests`), which also
  lists the methods of a table that a database does not have yet.
- `test/SQLite_Tests/`, `test/Postgres_Tests/`, `test/DuckDB_Tests/`,
  `test/Snowflake_Tests/`, `test/Microsoft_Tests/` — one project per backend.
