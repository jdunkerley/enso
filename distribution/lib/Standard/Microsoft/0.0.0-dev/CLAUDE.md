# Standard.Microsoft

Microsoft cloud integrations: SQL Server / Azure SQL via `Standard.Database`,
Azure Blob Storage, OneDrive file access, and Microsoft 365 credentials.

## Main entry points

- `SQLServer_Details` — `Database.connect` argument:
  `SQLServer host credentials port=1433 database=…`.
- `SQLServer_Connection` — connection type (returned by `Database.connect`).
- `OneDrive` — OneDrive root entry; `OneDrive.root credentials`.
- `OneDrive_File` — file abstraction over OneDrive paths.
- `Azure_Storage` — Blob Storage operations: `Azure_Storage.blob_containers`.
- `Azure_Credential` — Azure credential variants.
- `Microsoft365_Credential` — M365 credential variant (used by OneDrive).

## Common usage

```
from Standard.Microsoft import SQLServer_Details, OneDrive

conn = Database.connect (SQLServer_Details.SQLServer "localhost" creds port=1433 database="mydb")
table = conn.query "users"
in_memory = table.read

secret = Enso_Secret.get 'Microsoft365_ci_test_credential'
root = OneDrive.root secret
files = root.list

containers = Azure_Storage.blob_containers account="myaccount" cred=Azure_Credential.Default
```

## SQL Server limits

SQL Server 2022 or Azure SQL is the oldest supported; connecting to an older one
warns. Every upload of 300 rows or more goes through bulk copy
(`SQLServerBulkInsert` in `std-bits/microsoft`), so `bulk_load` is no faster
than `select_into_database_table`: it adds `if_exists`. Into an existing table
it takes the types that `update_rows` takes.

A table in SQL Server does not support `text_cleanse`, as it has no regex, so
`text_replace` takes a plain text too. The other things that behave differently:

- A number with no result (`sqrt` or a log of a negative number, a power too
  large, a division by zero) is `Nothing`, not NaN or infinity, which SQL Server
  does not have; an upload stores those as `Nothing` as well, with no warning.
- A quotient of decimals keeps as many places as their types leave room for in
  38 digits, and never fewer than 6.
- A date, or a text with a time and no zone, that becomes a `Date_Time` is taken
  for one of this computer's time zone, as in memory (`AT TIME ZONE` in the
  dialect). SQL of your own, such as `CAST('2024-07-01' AS DATETIMEOFFSET)`,
  takes it for UTC.
- `==`, `starts_with`, `distinct` and the like follow the collation of the
  database, which usually ignores case. `replace` and `index_of` are exact
  unless asked otherwise.
- `length`, `left`, `right`, `mid` and `reverse` count code points, as
  PostgreSQL does, not graphemes. Upper-casing leaves `ß` as it is.

## SQL Server aggregates

`First` and `Last` need an `order_by`. `Product` needs SQL Server 2025 or Azure
SQL (the connection probes for it). `Shortest` and `Longest` count code points.
"The first row", which decides ties and the order of `Concatenate`, is by the
table's sort or else its primary key; a table with neither has no such order,
and `First` and `Last` then take tied rows by their values. Each `Percentile` or
`Median` of a query sorts the rows of each group for itself, so several cost as
many sorts. A query takes at most 2,100 parameters, and a constant of a computed
column is sent once for each place the column is written, which these subqueries
do several times: many aggregates of computed columns can reach the limit. T-SQL
has no aggregate for most of these, so `src/Internal/SQLServer_Aggregates`
numbers the rows of each group in a subquery. The shared comparison case
`product` expects a refusal, as CI runs SQL Server 2022; on 2025 it differs in
its type only (`Decimal`, which holds a large product, against `Integer`).

A temporary table gets a name starting with `#`, so use the returned table's
`name`, not the one asked for. A text column of a primary key is limited to 450
characters (`create_table` keys on the first column by default).

## Layout

- `src/SQLServer_Connection.enso` — connection type.
- `src/Connection/` — `SQLServer_Details`, dialect details.
- `src/OneDrive.enso`, `src/OneDrive_File.enso` — OneDrive integration.
- `src/Azure.enso`, `src/Azure_Storage.enso`, `src/Azure_Credential.enso`,
  `src/Azure_Environment.enso` — Azure services.
- `src/Microsoft365_Credential.enso` — M365 auth.
- `src/SQLServer_Data_Link.enso` — data-link persistence.

## Where to read more

- `src/SQLServer_Connection.enso` — DB connection API.
- `src/OneDrive.enso` — OneDrive file access.
- `src/Azure_Storage.enso` — Blob Storage.
- `test/Microsoft_Tests/src/SQLServer_Spec.enso`, `OneDrive_Spec.enso`,
  `Azure_Storage_Spec.enso` — examples.
