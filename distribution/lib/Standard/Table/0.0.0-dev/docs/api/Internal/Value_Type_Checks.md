## Enso Signatures 1.0
## module Standard.Table.Internal.Value_Type_Checks
- are_comparable arg1:Standard.Base.Any.Any arg2:Standard.Base.Any.Any -> Standard.Base.Nothing.Nothing!Standard.Table.Errors.Invalid_Value_Type
- can_be_equal arg1:Standard.Base.Any.Any arg2:Standard.Base.Any.Any -> Standard.Base.Nothing.Nothing!(Standard.Table.Errors.Invalid_Value_Type|Standard.Table.Errors.Coordinate_System_Mismatch)
- can_be_equal_if_geometries column_1:Standard.Table.Column.Column column_2:Standard.Table.Column.Column -> Standard.Base.Nothing.Nothing!(Standard.Table.Errors.Invalid_Value_Type|Standard.Table.Errors.Coordinate_System_Mismatch)
- has_date argument:Standard.Base.Any.Any -> Standard.Base.Nothing.Nothing!Standard.Table.Errors.Invalid_Value_Type
- has_time argument:Standard.Base.Any.Any -> Standard.Base.Nothing.Nothing!Standard.Table.Errors.Invalid_Value_Type
- is_boolean argument:Standard.Base.Any.Any -> Standard.Base.Nothing.Nothing!Standard.Table.Errors.Invalid_Value_Type
- is_date argument:Standard.Base.Any.Any -> Standard.Base.Nothing.Nothing!Standard.Table.Errors.Invalid_Value_Type
- is_date_or_time argument:Standard.Base.Any.Any -> Standard.Base.Nothing.Nothing!Standard.Table.Errors.Invalid_Value_Type
- is_date_time argument:Standard.Base.Any.Any -> Standard.Base.Nothing.Nothing!Standard.Table.Errors.Invalid_Value_Type
- is_integer argument:Standard.Base.Any.Any -> Standard.Base.Nothing.Nothing!Standard.Table.Errors.Invalid_Value_Type
- is_numeric argument:Standard.Base.Any.Any -> Standard.Base.Nothing.Nothing!Standard.Table.Errors.Invalid_Value_Type
- is_text argument:Standard.Base.Any.Any -> Standard.Base.Nothing.Nothing!Standard.Table.Errors.Invalid_Value_Type
