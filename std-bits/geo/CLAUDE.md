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

**No coordinates are changed from one system to another here**, so there is no
Proj4J and no EPSG data. The data has terms of its own (no profit from the data
itself, its owner named, and the terms passed on to whoever gets it); read them
before adding it.
