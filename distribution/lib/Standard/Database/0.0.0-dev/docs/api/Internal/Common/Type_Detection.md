## Enso Signatures 1.0
## module Standard.Database.Internal.Common.Type_Detection
- type Found_Type
    - Value value_type:(Standard.Table.Value_Type.Value_Type|Standard.Base.Nothing.Nothing) problem:Standard.Base.Any.Any has_white_space:Standard.Base.Data.Boolean.Boolean
- type Text_Class
    - boolean -> Standard.Base.Any.Any
    - date -> Standard.Base.Any.Any
    - date_time -> Standard.Base.Any.Any
    - float -> Standard.Base.Any.Any
    - integer -> Standard.Base.Any.Any
    - other_date -> Standard.Base.Any.Any
    - other_number -> Standard.Base.Any.Any
    - other_time -> Standard.Base.Any.Any
    - text -> Standard.Base.Any.Any
    - time -> Standard.Base.Any.Any
- text_class_by_patterns text:Standard.Database.SQL.SQL_Builder matches:(Standard.Base.Data.Text.Text -> Standard.Database.SQL.SQL_Builder) fits_integer:Standard.Database.SQL.SQL_Builder -> Standard.Database.SQL.SQL_Builder
- types_of_texts connection:Standard.Base.Any.Any context:Standard.Database.Internal.IR.SQL_IR_Source.SQL_IR_Source columns:(Standard.Base.Data.Vector.Vector Standard.Database.Internal.IR.Internal_Column.Internal_Column) -> (Standard.Base.Data.Vector.Vector Standard.Database.Internal.Common.Type_Detection.Found_Type)
- types_of_values connection:Standard.Base.Any.Any context:Standard.Database.Internal.IR.SQL_IR_Source.SQL_IR_Source columns:(Standard.Base.Data.Vector.Vector Standard.Database.Internal.IR.Internal_Column.Internal_Column) shrink:Standard.Base.Data.Boolean.Boolean -> Standard.Base.Data.Vector.Vector
