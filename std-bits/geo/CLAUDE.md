# std-bits/geo

`Standard.Geo`'s Java (`org.enso.geo`): the calculations of the `st_*` functions
on tables in memory, packaged as `std-geo.jar` in the library's `polyglot/java`
with the two libraries that it calls. `std-base` and `std-table` are `provided`.

- `SpatialEngine` — one static function for each `st_*` function, from columns
  to a column. `Standard.Table` has the functions themselves, and finds this
  class through the service `Standard.Table.Spatial_Engine.Spatial_Engine_SPI`
  in the library's `package.yaml`. A rename here breaks it without a compile
  error.
- `Ellipsoid` — distances, lengths and areas by GeographicLib, as DuckDB does.
- `JtsGeometries` — from the `Geometry` of `std-bits/table` to one of JTS and
  back. JTS itself stays inside this project.
- `GeoJsonReader` — GeoJSON text to a geometry.

The answers must be those of DuckDB: `Spatial_Spec` in
`Standard.Database_Test_Suite` runs the same calls on both.

- **Everything goes through `SpatialEngine.forEachRow`**: blocks of rows, each
  on several threads. `ProgressReporter.advance`, between the blocks, is what
  makes Stop work. A loop beside it cannot be stopped.
- **An edge is the shortest line between its ends**, so one that spans 180
  degrees or more is measured the other way round, and a middle is that of the
  flat map. DuckDB gives the same numbers. In memory the result counts such rows
  (`Result.wide`), and Enso makes a `Wide_Geometry` warning of them.
- **Between opposite points of the earth there is no single shortest line**, and
  neither between points at opposite latitudes that are nearly opposite, such as
  two on the equator from 179.4 degrees on (`Ellipsoid.haveManyShortestLines`).
  In memory a shape with such an edge gives Nothing for its area, border and
  length, and a warning; DuckDB gives an arbitrary number, PostGIS an error. The
  distance of two such points is well defined.
- **What a longitude and a latitude may be** is in `Places` of `std-bits/table`,
  for every way to make a geometry. It allows the rounding errors of a
  calculation, and moves them onto the limit.

**No coordinates are changed from one system to another here**, so there is no
Proj4J and no EPSG data. The data has terms of its own (no profit from the data
itself, its owner named, and the terms passed on to whoever gets it); read them
before adding it.
