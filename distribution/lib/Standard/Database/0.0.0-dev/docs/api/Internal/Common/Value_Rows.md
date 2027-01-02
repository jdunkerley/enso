## Enso Signatures 1.0
## module Standard.Database.Internal.Common.Value_Rows
- type Value_Rows
    - column self name:Standard.Base.Data.Text.Text -> Standard.Database.Internal.IR.SQL_IR_Expression.SQL_IR_Expression
    - computed_once self connection:Standard.Base.Any.Any name:Standard.Base.Data.Text.Text is_number:Standard.Base.Data.Boolean.Boolean= -> Standard.Database.Internal.Common.Value_Rows.Value_Rows
    - of_columns connection:Standard.Base.Any.Any context:Standard.Database.Internal.IR.SQL_IR_Source.SQL_IR_Source names:(Standard.Base.Data.Vector.Vector Standard.Base.Data.Text.Text) items:Standard.Base.Data.Vector.Vector -> Standard.Database.Internal.Common.Value_Rows.Value_Rows
    - summary self connection:Standard.Base.Any.Any integers:Standard.Base.Data.Vector.Vector texts:Standard.Base.Data.Vector.Vector condition:(Standard.Database.Internal.IR.SQL_IR_Expression.SQL_IR_Expression|Standard.Base.Nothing.Nothing)= -> Standard.Base.Data.Dictionary.Dictionary
    - with_columns self alias:Standard.Base.Data.Text.Text new_columns:Standard.Base.Data.Vector.Vector -> Standard.Database.Internal.Common.Value_Rows.Value_Rows
- no_limit -> Standard.Base.Data.Numbers.Integer
- read_rows connection:Standard.Base.Any.Any query:Standard.Database.Internal.IR.SQL_IR_Statement.SQL_IR_Statement column_types:(Standard.Base.Data.Vector.Vector|Standard.Base.Nothing.Nothing)= -> Standard.Base.Data.Vector.Vector
