# std-bits/microsoft

Java side of `Standard.Microsoft`.

- `azure/`, `ms365/` — Azure credentials and Blob Storage, and Microsoft 365.
- `SQLServerBulkInsert` — the `BulkInsert` that `SQLServer_Connection` gives to
  `JDBC_Connection.create`: batches of 10,000 rows, which the driver sends with
  bulk copy under the properties set in `SQLServer_Details`.
- `SQLServerJDBCValueSetter` — how an upload binds dates and times. Bulk copy
  sends them as their `toString` and rejects one without seconds, which is how
  `java.time` writes a whole minute.

Test with `test/Microsoft_Tests`, which needs a SQL Server (`ENSO_SQLSERVER_*`).
