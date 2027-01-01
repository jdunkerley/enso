# Standard.Table

A columnar table library for in-memory and database-backed data. Provides
`Table` and `Column` types with filtering, sorting, aggregation, joins, pivots,
and reading/writing delimited text (CSV/TSV).

## Main entry points

- `Table.new` — create a table from `[[name, vector], …]`.
- `Table.from_rows` — create a table from header row + row vectors.
- `Table.from_objects` — build a table from a vector of objects.
- `Table.at` — get a column by name or index.
- `Table.set` — add or update a column.
- `Table.filter` — filter rows by condition (supports `..Equal`, `..Greater`,
  `..Less`, `..Between`, `..Is_In`, … via `Filter_Condition` autoscope).
- `Table.select_columns` / `Table.remove_columns` — pick or drop columns.
- `Table.sort` — sort rows.
- `Table.aggregate` — group rows; `Aggregate_Column` has `..Count`, `..Sum`,
  `..Average`, `..Group_By`, `..First`, … (autoscope). In memory the groups of
  it and of `cross_tab` are in order of first appearance (Note [Groups In Order
  Of First Appearance] in `MultiValueIndex.java`); a database promises no order,
  so a shared spec must not expect one.
- `Table.cross_tab` — pivot rows to columns with an aggregation.
- `Table.join` — join two tables; supports inner, left, right, full.
- `Column` — column type with `.map`, `.filter`, `.zip`, etc.

## Common usage

```
table = Table.new [['Name', ['John', 'Paul']], ['Age', [25, 35]]]

filtered = table.filter 'Age' (..Greater 30)

sorted = table.sort ['Age']

grouped = table.aggregate ['Name'] [..Count, ..Sum 'Age']

pivot = (Table.new [['Id', ['A','A']], ['B', ['Name','Country']], ['C', ['Ada','UK']]])
    . cross_tab ['Id'] 'B' (..First 'C')
```

## Layout

- `src/Table.enso` — `Table` type and operations.
- `src/Column.enso` — `Column` type.
- `src/Aggregate_Column.enso` — aggregation specs (`..Count`, `..Sum`, …).
- `src/Value_Type.enso` — column type system.
- `src/Geometry.enso` — a point, line or polygon, over the Java `Geometry` of
  `std-bits/table` (`org.enso.table.geometry`), and `Value_Type.Geometry`.
- `src/Delimited/` — CSV/TSV reading and writing.
- `src/Extensions/` — type-extension methods (e.g. `Vector.to_table`).
- `src/Internal/Viz_Helpers.enso`, `src/Internal/In_Memory_Viz_Source.enso` —
  the conversion of `Table` to `Viz_Table`.
- `src/Internal/Column_Kinds.enso` — `of_value_type`, the `Column_Kind` of a
  `Value_Type`; `Table` and `Row` answer `Widget_Columns` from it (schema only).
  The database does the same without querying: see Database's CLAUDE.md.

## Geometries

- **A column of geometries has one coordinate system**, the EPSG number in
  `Value_Type.Geometry`; each value carries it too. Where two systems meet (a
  union, a join, `==`, `fill_nothing`, a column from a vector), it is a
  `Coordinate_System_Mismatch`, never `Mixed`: no later calculation would be
  right. The check is in `Value_Type_Helpers.reconcile_types` and
  `Value_Type_Checks.can_be_equal`; Java throws for what it meets while reading.
- **They are equal or not, but have no order**: `has_ordering` is False, and
  `resolve_order_by` and `Maximum`/`Minimum` refuse them (DuckDB would sort them
  by their bytes).
- **Nothing here calculates with them.** The `st_*` functions are here
  (`Spatial_Table.enso`, and the three that make geometries on `Table`), and
  their calculations in memory in `Standard.Geo`, found through the service
  `Spatial_Engine_SPI` (`src/Spatial_Engine.enso`) without an import. What needs
  no calculation is here: points from two columns (`PointStorage`, which copies
  no numbers), and writing WKT and GeoJSON.
- An in-memory table is a `Spatial_Table` too if it has a column of geometries
  (`Table_Refinements`), so only such a table offers all the `st_*` functions.
- **One meaning for both engines**: `Spatial_Spec` in
  `Standard.Database_Test_Suite` runs the same calls in memory, on DuckDB and on
  PostgreSQL with PostGIS. Add a function there first.

## Things to avoid in generated code

- `Column.map`, `Table.rows` and `.to_vector.map` where a Table or Column method
  exists — `table.set (expr "[Price] * [Qty]") as="Total"`, Column arithmetic,
  `text_replace`, `trim`, `parse`, `fill_nothing`, `iif`, `filter`, `aggregate`,
  `merge`/`replace` for lookups. They run over the whole column at once and on a
  database table become SQL; `map` fails on a database column and its
  `to_vector` stops at 1,000 values.

- Joins with mismatched key types silently produce mismatch markers — verify
  column types are compatible before joining.

- EDI (ANSI X12) reading is not part of this library: it moved to `Standard.EDI`
  (`from Standard.EDI import all`).

- Fixed-width text reading is not part of this library either: it moved to
  `Standard.Fixed_Width` (`from Standard.Fixed_Width import all`).

- Alteryx `.yxdb` reading is not part of this library either: it moved to
  `Standard.YXDB` (`from Standard.YXDB import all`).

- Excel (`.xlsx`, `.xls`, `.xlsb`) reading and writing is not part of this
  library either: it moved to `Standard.Excel`
  (`from Standard.Excel import all`).

## Column pickers in annotations

- Annotate a column argument with a static `Widget.Column_Name …`,
  `Widget.Column_Names …`, `Widget.Column_Vector` or `Widget.Order_By` value
  (`from Standard.Base.Metadata import Widget`). The widget is a _reference_:
  the IDE reads the table's columns once per node and expands the reference, so
  never copy column names into a widget.
- Add `kinds=[Column_Kind.Numeric]` (and so on) only where the method cannot
  usefully take other kinds: it rejects them with a type error, fails on them
  later, or answers `Nothing`. Leave it off where any column is fine, and where
  the method accepts a kind in any path (`Maximum` takes `Mixed`,
  `expand_to_rows` passes a non-aggregate through, `format` formats anything).
- **A widget that depends on another argument is a resolver** (Base's
  `CLAUDE.md`, "Resolvers"): write the dependency as a parameter named after the
  argument, defaulted to `Nothing`
  (`make_filter_condition_selector table (column = Nothing)`), and pre-apply
  configuration in the annotation or write a lambda of the table
  (`@term (table-> Widget_Helpers.make_column_ref_by_name_selector table add_text=True)`).
  Never cache a widget on the table (`TableValueCache` is the table view's).
  `Simple_Expression` and `Generate_Rows_Range` have resolver defaults
  (`Widget.from … = Widget.Resolver …`), used by `@value`/`@over` as
  `(Widget.from X)`.
- The builders in `src/Internal/Widget_Helpers.enso` return references too. A
  composite builder nests the references of its parts as the options of a
  grouped choice; it does not build a column list (except rename's item default,
  which needs the names). A `kinds=` argument needs
  `import Standard.Base.Metadata.Column_Kind.Column_Kind`.

## Where to read more

- `src/Table.enso` — type definition with method docs.
- `src/Aggregate_Column.enso` — list of aggregation constructors.
- `test/Table_Tests/src/In_Memory/` — comprehensive in-memory examples.
- `distribution/lib/Standard/Database_Test_Suite/0.0.0-dev/src/Common_Table_Operations/`
  — operations that work on both in-memory and database tables.
