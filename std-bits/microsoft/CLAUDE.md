# std-bits/microsoft

Java side of `Standard.Microsoft`.

- `azure/`, `ms365/` — Azure credentials and Blob Storage, and Microsoft 365.
- `SQLServerBulkInsert` — the `BulkInsert` that `SQLServer_Connection` gives to
  `JDBC_Connection.create`. From 300 rows it runs `SQLServerBulkCopy` itself,
  with our own `ISQLServerBulkData`; fewer rows, and whatever bulk copy would
  not write as an insert does (identity, computed and `rowversion` columns, a
  value of another kind than its column), go through plain inserts, where the
  server converts or refuses. A bulk copy has one limit of time for the whole of
  it: the connection's `queryTimeout` for each batch of 10,000 rows, and none if
  it has none.
- `SQLServerColumn` — what bulk copy is given for each type of column. Dates and
  times are given as text, which the server converts: an offset with seconds, as
  places had before time zones, must first be moved to whole minutes at the same
  moment, which is all that `DATETIMEOFFSET` keeps.

Leave the driver's own bulk copy of batches (`useBulkCopyForBatchInsert`) off,
and keep the checks in `SQLServerColumn`. With it, or with unchecked values, the
driver (13.6.0) writes wrong values without an error:

- it trims a column name and then matches it with the untrimmed one, so that
  column and those after it are written as `NULL`. Map columns by position.
- it cuts a number to the width of `TINYINT` (300 becomes 44).
- it leaves out the values given for a computed column.
- it sends text for a `VARCHAR(MAX)` of a UTF-8 collation that the server cannot
  read.
- an exception from `getRowData` is reported only as "Unable to retrieve data
  from the source", so every value is converted before the first is sent.

Test with `test/Microsoft_Tests`, which needs a SQL Server (`ENSO_SQLSERVER_*`).
