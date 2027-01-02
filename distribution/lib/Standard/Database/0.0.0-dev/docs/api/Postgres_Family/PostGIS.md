## Enso Signatures 1.0
## module Standard.Database.Postgres_Family.PostGIS
- as_text geometry:Standard.Database.Internal.IR.SQL_IR_Expression.SQL_IR_Expression -> Standard.Database.Internal.IR.SQL_IR_Expression.SQL_IR_Expression
- columns_without_system table:Standard.Base.Any.Any -> Standard.Base.Data.Vector.Vector
- expression function:Standard.Base.Data.Text.Text arguments:Standard.Base.Data.Vector.Vector coordinate_system:Standard.Base.Data.Numbers.Integer -> Standard.Database.Internal.IR.SQL_IR_Expression.SQL_IR_Expression
- geometry_sources metadata:Standard.Base.Any.Any columns:Standard.Base.Data.Vector.Vector -> Standard.Base.Data.Vector.Vector
- in_system geometry:Standard.Database.Internal.IR.SQL_IR_Expression.SQL_IR_Expression coordinate_system:Standard.Base.Data.Numbers.Integer -> Standard.Database.Internal.IR.SQL_IR_Expression.SQL_IR_Expression
- is_geometry_column column:Standard.Base.Any.Any -> Standard.Base.Data.Boolean.Boolean
- known_geometry column:Standard.Base.Any.Any -> Standard.Base.Data.Boolean.Boolean
- longitude_latitude_hint column_name:Standard.Base.Data.Text.Text -> Standard.Base.Data.Text.Text
- meeting operation:Standard.Base.Data.Text.Text operands:Standard.Base.Data.Vector.Vector expressions:Standard.Base.Data.Vector.Vector -> Standard.Base.Data.Vector.Vector
- operations -> Standard.Base.Data.Vector.Vector
- preserved_type operation:Standard.Base.Data.Text.Text arguments:(Standard.Base.Data.Vector.Vector|Standard.Base.Nothing.Nothing) -> Standard.Base.Any.Any
- require connection:Standard.Base.Any.Any -> Standard.Base.Any.Any
- result_type function:Standard.Base.Data.Text.Text coordinate_system:Standard.Base.Data.Numbers.Integer -> (Standard.Database.SQL.SQL_Type|Standard.Base.Nothing.Nothing)
- sql_type coordinate_system:Standard.Base.Data.Numbers.Integer -> Standard.Database.SQL.SQL_Type
- strip_systems connection:Standard.Base.Any.Any table_name:Standard.Base.Data.Text.Text columns:Standard.Base.Data.Vector.Vector -> Standard.Base.Nothing.Nothing
- value_type given:Standard.Database.SQL.SQL_Type -> (Standard.Table.Value_Type.Value_Type|Standard.Base.Nothing.Nothing)
- with_coordinate_systems connection:Standard.Base.Any.Any probe:Standard.Base.Any.Any columns:Standard.Base.Data.Vector.Vector sources:Standard.Base.Data.Vector.Vector -> Standard.Base.Data.Vector.Vector
