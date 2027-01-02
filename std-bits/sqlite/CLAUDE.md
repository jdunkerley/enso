# std-bits/sqlite

Java for `Standard.SQLite` (`distribution/lib/Standard/SQLite/`): Enso's own
functions for SQL, and the packaging of the driver. `build.sbt`'s `std-sqlite`
also thins the `sqlite-jdbc` driver into `polyglot/java` (through
`lib/java/sqlite-wrapper`) and puts its native library in `polyglot/lib`. The
JDBC plumbing is `std-bits/database`'s.

## Enso's own functions (`org.enso.sqlite`)

SQLite runs in our process, so SQL can call Java. `SQLiteFunctions.register`,
called once for every connection by `SQLite_Connection.create`, adds the
functions that run the in-memory table's code where SQLite's own give other
answers:

| Function                                                                    | As in memory                                                   |
| --------------------------------------------------------------------------- | -------------------------------------------------------------- |
| `enso_upper`, `enso_lower`, `enso_proper`, `enso_fold` `(text[, language])` | `Text.to_case`, `to_case_insensitive_key`; language as `tr-TR` |
| `enso_length(text)`, `enso_reverse(text)`                                   | graphemes, not code points                                     |
| `enso_regex_match(text, pattern)`                                           | `Column.regex_match`: the whole text                           |
| `text REGEXP pattern` (`regexp(pattern, text)`)                             | any part of the text, as elsewhere in SQL                      |
| `enso_to_integer(x)`, `enso_to_float(x)`, `enso_to_boolean(x)`              | `parse` with `1,234.5`; missing on failure and out of range    |
| `enso_format_number(x, format[, language])`                                 | `Float.format`                                                 |
| `enso_mode(x)`, also as a window                                            | `Mode`, but the smallest of equally common values              |
| `enso_median(x)`, `enso_percentile(x, p)`                                   | `Median`, `Percentile`                                         |
| `enso_product(x)`                                                           | `Product`; fails where a whole number gets too large           |
| `enso_shortest(x)`, `enso_longest(x)`                                       | `Shortest`, `Longest`, but the smallest of equally long texts  |

- The dialect (`make_dialect_operations` in `SQLite_Dialect.enso`) uses them for
  the operations of the same name. **Use SQLite's own function where it gives
  the same answer**: a call of ours costs about 1 µs a row. The driver's
  `median` and `percentile_cont` fail on an infinite value, and its `mode`,
  `proper` and `reverse` have other results.
- **Never put them in DDL**: see Note [Enso Functions Stay Out Of The File] in
  `SQLiteFunctions`. SQLite refuses them there itself, except in a view or
  trigger that is only created and never used.
- A missing argument gives a missing result. A wrong one throws
  `IllegalArgumentException`, which arrives as an SQL error that begins with the
  function's name; `SQLite_Error_Mapper.enso` takes SQLite's words off it.
- A function must give the same result for the same arguments, whatever rows
  came before: they are registered as deterministic. That is why
  `enso_to_integer` has fixed separators and makes a parser for each value.
- The rows of a group come in no order that could be relied on (`First` in the
  same query changes it), so an aggregate's result must not depend on it: the
  smallest of equally good values, as in PostgreSQL.
- An aggregate is a `GroupFunction`. Each group is a clone of the registered
  object, so `reset()` must make its state anew. Without a `remove` it works as
  a running window, not as a sliding one.
- Tests: `test/SQLite_Tests/src/Enso_Functions_Spec.enso` compares them with the
  in-memory functions through raw SQL; `SQLiteFunctionsTest` in `std-bits/tests`
  checks that a closed connection is freed.

## Dates and times

SQLite has no type for them; a column declared as one holds text, in the form of
`SQLiteDates` (`2024-02-29`, `10:11:12.5`, and UTC with `+00:00` for a zone), so
that text order is time order.

- `SQLiteDates.survey` reads the date-declared columns of a table when it is
  queried (`SQLite_Dates.adapt_columns`), every row until a value is no date: a
  column is a date only if all values are. SQLite looks for values in other
  forms in one pass over the table, and the columns that have one are read in a
  second; a view is read once. `is_trivial_query` does not look again
  (`make_table_for_name adapt_columns=False`). Where some are in another form
  (`T`, `Z`, an offset, no seconds), the column's expression is
  `enso_date_text(column, kind)`, which no index serves.
- Columns with and without a zone hold different texts for the same moment.
  `Database/Internal/Common/Date_Forms` brings them into one form wherever two
  columns are compared (`make_op`, joins, lookup joins, `is_in`) and converts
  what is written into a column (uploads, `update_rows`, `delete_rows`). A new
  operation that compares or writes columns has to go through it.
- `SQLiteJDBCValueSetter` binds dates as that text: the driver would write
  `2024-02-29T10:00`, and a date as milliseconds.
- `SQLiteColumnFetcherFactory` parses the text: the driver reads `10:11:12.5` as
  5 ms and fails on a date.
- Never `CAST` to a date type: SQLite gives the year, as a number. And its
  `date('2024-02-30')` is 1 March; `SQLiteDates` rejects such a value.

## Reading whole numbers

Where whole numbers overflow, SQLite goes on with a float.
`SQLiteColumnFetcherFactory` reads such a value of an integer column as missing,
with memory's `Arithmetic_Overflow` warning. It does so only where a result is
read: inside a query the float takes part in comparisons.

The engine runs only on the JVM (the native image went in #664): the library
loads the driver and its native library from the bundle. Do not add a
`native-image.properties` or reflect config here: nothing reads it.
