## Enso Signatures 1.0
## module Standard.Database.Internal.Common.Conversion_Helpers
- type Conversion
    - Value column:Standard.Database.Internal.IR.Internal_Column.Internal_Column bad_value:(Standard.Database.Internal.IR.SQL_IR_Expression.SQL_IR_Expression|Standard.Base.Nothing.Nothing) make_problem:(Standard.Base.Data.Numbers.Integer -> Standard.Base.Data.Vector.Vector -> Standard.Base.Any.Any) is_text:Standard.Base.Data.Boolean.Boolean=
- convert connection:Standard.Base.Any.Any context:Standard.Database.Internal.IR.SQL_IR_Source.SQL_IR_Source column:Standard.Database.Internal.IR.Internal_Column.Internal_Column target_type:Standard.Database.SQL.SQL_Type -> Standard.Database.Internal.Common.Conversion_Helpers.Conversion
- find_problems connection:Standard.Base.Any.Any context:Standard.Database.Internal.IR.SQL_IR_Source.SQL_IR_Source conversions:(Standard.Base.Data.Vector.Vector Standard.Database.Internal.Common.Conversion_Helpers.Conversion) on_problems:Standard.Base.Errors.Problem_Behavior.Problem_Behavior -> Standard.Base.Any.Any
- text_pattern type:Standard.Table.Value_Type.Value_Type around:Standard.Base.Data.Text.Text= also:Standard.Base.Data.Text.Text= -> Standard.Base.Data.Text.Text
- white_space_set escape:(Standard.Base.Data.Text.Text -> Standard.Base.Data.Text.Text) -> Standard.Base.Data.Text.Text
- white_space_text -> Standard.Base.Data.Text.Text
