## Enso Signatures 1.0
## module Standard.Database.Internal.Common.Format_Helpers
- type Moment_Pattern
    - names self pattern:Standard.Base.Data.Text.Text values:Standard.Base.Data.Vector.Vector -> (Standard.Base.Data.Vector.Vector Standard.Base.Data.Text.Text)
    - read formatter:Standard.Base.Data.Time.Date_Time_Formatter.Date_Time_Formatter usual_name:Standard.Base.Data.Text.Text= -> (Standard.Database.Internal.Common.Format_Helpers.Moment_Pattern|Standard.Base.Nothing.Nothing)
    - to_part self node:Standard.Base.Any.Any -> Standard.Database.Internal.Common.Format_SQL.Format_Part
- convert connection:Standard.Base.Any.Any context:Standard.Database.Internal.IR.SQL_IR_Source.SQL_IR_Source column:Standard.Database.Internal.IR.Internal_Column.Internal_Column target_type:Standard.Database.SQL.SQL_Type formats:Standard.Base.Data.Vector.Vector -> Standard.Database.Internal.Common.Conversion_Helpers.Conversion
- format connection:Standard.Base.Any.Any value:Standard.Database.Internal.IR.SQL_IR_Expression.SQL_IR_Expression value_type:Standard.Table.Value_Type.Value_Type format:(Standard.Base.Data.Text.Text|Standard.Base.Data.Time.Date_Time_Formatter.Date_Time_Formatter) locale:Standard.Base.Data.Locale.Locale -> Standard.Database.Internal.IR.SQL_IR_Expression.SQL_IR_Expression
- parse_formats dialect:Standard.Base.Any.Any target:Standard.Table.Value_Type.Value_Type formatter:Standard.Table.Data_Formatter.Data_Formatter -> (Standard.Base.Data.Vector.Vector (Standard.Database.Internal.Common.Format_SQL.Parse_Format|Standard.Base.Nothing.Nothing))
