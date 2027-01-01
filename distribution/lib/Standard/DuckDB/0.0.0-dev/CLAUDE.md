# Standard.DuckDB

In-process analytical database backend for `Standard.Database`. Use for fast
local SQL on in-memory or on-disk DuckDB databases, plus native Parquet
read/write.

## Main entry points

- `DuckDB.In_Memory` — `Database.connect` argument for an ephemeral in-memory
  database.
- `DuckDB.From_File path` — `Database.connect` argument for an on-disk `.duckdb`
  file.
- `DuckDB_Connection` — the connection type returned by `Database.connect`.
- `DuckDB_Format` — file-format SPI for `.duckdb` files.
- `DuckDB_GeoFormat` — spatial file-format support.
- `Parquet_Format` — read/write Parquet files via `Data.read` / `Table.write`.

## Common usage

```
conn = Database.connect DuckDB.In_Memory

t = Table.new [['x', [1, 2, 3]], ['y', ['a','b','c']]]
db_t = t.select_into_database_table conn "my_table"

q = conn.query "my_table"
filtered = q.filter 'x' (..Greater 1)
result = filtered.read

file_conn = Database.connect (DuckDB.From_File "/tmp/mydb.duckdb")
```

## Layout

- `src/DuckDB.enso` — `DuckDB.In_Memory`, `DuckDB.From_File`.
- `src/DuckDB_Connection.enso` — connection type.
- `src/DuckDB_Format.enso` — file format.
- `src/DuckDB_GeoFormat.enso` — spatial file format.
- `SpatialExtension` (Java, `std-bits/duckdb`) — loads DuckDB's spatial
  extension.
- `src/File_Formats/` — Parquet and other format handlers.

## Spatial

- **The spatial extension is loaded before the first statement that needs it**
  (Note [The Spatial Extension Is Loaded When Needed] in
  `SpatialExtension.java`), so a connection, a table and a Parquet file need no
  network. DuckDB downloads it once per user and version; without it, what needs
  it is an `SQL_Error` that says so. The driver has `json`, `icu` and `parquet`
  built in; no other extension is loaded by us. SQL that uses the extension in a
  new way may need a word in `SpatialExtension.SPATIAL`.
- **Longitude first, everywhere.** `geometry_always_xy` is set with the load.
- **A geometry is recognised by the name of its type.** The JDBC type of
  `GEOMETRY` is BLOB, and of `GEOMETRY('EPSG:27700')`, which files and
  `ST_Transform` give, OTHER. `DuckDB_Type_Mapping` makes both a
  `Value_Type.Geometry`, without a label in longitude and latitude. A label that
  is not an EPSG number stays an `Unsupported_Data_Type`, and reading it is an
  error. A box (`BOX_2D`) is no geometry.
- **Geometries go in and out as WKB**, and as WKT for a query's parameter, which
  DuckDB casts by itself. None of that needs the extension, but creating a
  column with a label does.
- **DuckDB compares the coordinates of two geometries and not their systems**,
  so we check those before a comparison or a join.
- **The functions that give meters (`ST_*_Spheroid`) take any number for a
  degree**, whatever the coordinate system of the column says. So
  `expect_longitude_latitude` makes a column in another one an error.
- `test/DuckDB_Tests/src/DuckDB_Spatial_Spec.enso` has the known answers. Where
  the extension cannot be downloaded, its spatial group is pending, not failed.

## Things to avoid in generated code

- Assuming an `In_Memory` database persists — close the connection and the data
  is gone. Use `From_File` for persistence.

## Where to read more

- `src/DuckDB.enso` — connection constructors with doc-block examples.
- `test/DuckDB_Tests/src/DuckDB_Spec.enso` — full test suite.
- `distribution/lib/Standard/Database/CLAUDE.md` — `DB_Table` semantics.
