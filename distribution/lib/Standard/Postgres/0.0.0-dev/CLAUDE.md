# Standard.Postgres

PostgreSQL backend for `Standard.Database`: connect to a server, query it as a
deferred `DB_Table`, and open saved PostgreSQL data links.

## Main entry points

- `Postgres.Server host port database …` — `Database.connect` argument for a
  PostgreSQL server (host, port, database, schema, credentials, SSL mode, client
  certificate; see the doc block in `src/Postgres.enso`).
- `Postgres_Connection` — the connection type returned by `Database.connect`.
- Data links of type `Postgres_Connection` — read with `Data.read`. Files
  written before this library existed (`libraryName: Standard.Database`) still
  work.
- `SSL_Mode` and `Client_Certificate` are not in this library: they come from
  `Standard.Database`.

## Common usage

```
from Standard.Database import all
from Standard.Postgres import all

conn = Database.connect (Postgres.Server "localhost" 5432 "mydb")
t = conn.query "my_table"
result = t.read
```

## Schemas

`query` and `read` take `..Table_Name name schema` (their dropdown offers every
schema's tables). A bare name is looked up on the connection's `search_path`.
`create_table`, `select_into_database_table` and `bulk_load` write to the
connection's schema: use `set_schema` for another. A name is taken for them when
`search_path` already resolves it
(`Dialect_Flag.Table_Names_Follow_Search_Path`).

## Spatial data

With the PostGIS extension in the database (`CREATE EXTENSION postgis;`), a
`geometry` column is a `Value_Type.Geometry`, and tables have the `st_*` methods
and spatial join conditions. See "Spatial functions" in
`distribution/lib/Standard/Database/CLAUDE.md`.

## Layout

- `src/Postgres.enso` — `Postgres.Server`.
- `src/Postgres_Connection.enso` — connection type.
- `src/Postgres_Data_Link.enso` — private; the saved data link type.
- `src/Internal/` — `Pgpass` (the `.pgpass` reader, Postgres only) and the SPI
  registrations (`Postgres_Services`).
- The shared dialect, type mapping and error mapper are
  `Standard.Database.Postgres_Family` (DuckDB and Redshift use them too);
  `Postgres_Connection` uses the family type mapping directly.

## Things to avoid in generated code

- Moved out of `Standard.Database`; `from Standard.Postgres import all` is
  needed in code run outside the IDE (the IDE adds it).
- Importing `SSL_Mode` or `Client_Certificate` from `Standard.Postgres`; take
  them from `Standard.Database`.

## Where to read more

- `test/Postgres_Tests/` — the Postgres test project (the shared suite and
  `Postgres_Spec.enso`; needs a running server).
- `distribution/lib/Standard/Database/CLAUDE.md` — `DB_Table` semantics.
