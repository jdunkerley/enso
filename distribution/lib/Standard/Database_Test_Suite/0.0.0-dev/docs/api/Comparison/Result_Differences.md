## Enso Signatures 1.0
## module Standard.Database_Test_Suite.Comparison.Result_Differences
- type Result_Differences
    - Value memory:Standard.Base.Data.Text.Text database:Standard.Base.Data.Text.Text
    - between memory:Standard.Database_Test_Suite.Comparison.Result_Differences.Result_Text database:Standard.Database_Test_Suite.Comparison.Result_Differences.Result_Text -> Standard.Database_Test_Suite.Comparison.Result_Differences.Result_Differences
    - is_empty self -> Standard.Base.Data.Boolean.Boolean
- type Result_Text
    - Value columns:Standard.Base.Data.Vector.Vector rows:Standard.Base.Data.Vector.Vector warnings:Standard.Base.Data.Vector.Vector is_ordered:Standard.Base.Data.Boolean.Boolean failure:(Standard.Base.Data.Text.Text|Standard.Base.Nothing.Nothing)= message:Standard.Base.Data.Text.Text=
    - of ~action:Standard.Base.Any.Any is_ordered:Standard.Base.Data.Boolean.Boolean -> Standard.Database_Test_Suite.Comparison.Result_Differences.Result_Text
- show value:Standard.Base.Any.Any -> Standard.Base.Data.Text.Text
