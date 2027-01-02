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
| `enso_mode(x)`, also as a window                                            | `Mode`, with its rule for ties                                 |
| `enso_deviation(x)`, `enso_deviation_population(x)`                         | the standard deviation, without sums of squares that overflow  |

- **Use SQLite's own function where it gives the same answer**: a call of ours
  costs about 1 µs a row. The driver has `median` and `percentile_cont`, which
  agree with ours (infinity is an error there); not its `mode`, `proper` and
  `reverse`, which do not.
- **Never put them in DDL**: see Note [Enso Functions Stay Out Of The File] in
  `SQLiteFunctions`. SQLite refuses them there itself, except in a view or
  trigger that is only created and never used.
- A missing argument gives a missing result. A wrong one throws
  `IllegalArgumentException`, which arrives as an SQL error that begins with the
  function's name; `SQLite_Error_Mapper.enso` takes SQLite's words off it.
- A function must give the same result for the same arguments, whatever rows
  came before: they are registered as deterministic. That is why
  `enso_to_integer` has fixed separators and makes a parser for each value.
- A new aggregate must make its state anew in `clone()`: each group is a clone
  of the registered object.
- Tests: `test/SQLite_Tests/src/Enso_Functions_Spec.enso` compares them with the
  in-memory functions through raw SQL; `SQLiteFunctionsTest` in `std-bits/tests`
  checks that a closed connection is freed.

The engine runs only on the JVM (the native image went in #664): the library
loads the driver and its native library from the bundle. Do not add a
`native-image.properties` or reflect config here: nothing reads it.
