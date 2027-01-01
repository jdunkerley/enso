# std-bits/postgres

The Java of `Standard.Postgres`, built as `std-postgres.jar`, beside the
`postgresql` JDBC driver (and its `checker-qual`) that it ships in the library's
`polyglot/java`.

## `PostgresCopyInsert`

The `BulkInsert` (`std-bits/database`) that `Postgres_Connection` gives to
`JDBC_Connection.create`, so every upload to PostgreSQL runs `COPY … FROM STDIN`
on the caller's connection and transaction. Redshift does not use it: it keeps
the batched `INSERT` of `JDBCBatchInsert`.

- **Text format, not CSV**: line breaks are escaped, so the server's `line N` is
  row N of the upload.
- The server parses each value as the column's type, so a value must be written
  as PostgreSQL would have converted the bound parameter: a `float8` into a
  `numeric` column keeps 15 digits.
- A geometry is written as EWKT, as `PostGISValueSetter` binds it.
- Times are cut, not rounded, to microseconds; the columns are returned and the
  Enso side warns.
- Values of classes it cannot write (a driver's own objects, only possible in a
  `Mixed` column) send the whole upload through `JDBCBatchInsert`.
- `CopyManager` passes the audit wrapper by, so the statement is logged by
  `LocalAuditedConnection.auditStatement`.
- A failed or interrupted copy must be cancelled before the transaction ends, or
  the connection is unusable.

## Tests

`test/Postgres_Tests` (`Postgres_Upload_Spec.enso` and the shared upload specs);
they need a server.
