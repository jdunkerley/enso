## Enso Signatures 1.0
## module Standard.Database_Test_Suite.Comparison.Comparison_Case
- type Case_Builder
    - Value data:Standard.Database_Test_Suite.Comparison.Comparison_Case.Case_Data feature:Standard.Database.Dialects.Feature.Feature builder:Standard.Base.Any.Any
    - column self name:Standard.Base.Data.Text.Text compute:(Standard.Base.Any.Any -> Standard.Base.Any.Any) -> Standard.Base.Any.Any
    - formula self expression:Standard.Base.Data.Text.Text -> Standard.Base.Any.Any
    - table self name:Standard.Base.Data.Text.Text operation:Standard.Base.Function.Function ordered:Standard.Base.Data.Boolean.Boolean= other:(Standard.Database_Test_Suite.Comparison.Comparison_Case.Case_Data|Standard.Base.Nothing.Nothing)= -> Standard.Base.Any.Any
- type Case_Data
    - Value name:Standard.Base.Data.Text.Text columns:Standard.Base.Data.Vector.Vector needs:(Standard.Database.Dialects.Dialect_Flag.Dialect_Flag|Standard.Base.Nothing.Nothing)= time_zone:(Standard.Base.Data.Text.Text|Standard.Base.Nothing.Nothing)=
- type Case_Group
    - Value title:Standard.Base.Data.Text.Text data:Standard.Database_Test_Suite.Comparison.Comparison_Case.Case_Data cases:(Standard.Base.Data.Vector.Vector Standard.Database_Test_Suite.Comparison.Comparison_Case.Comparison_Case)
    - build title:Standard.Base.Data.Text.Text data:Standard.Database_Test_Suite.Comparison.Comparison_Case.Case_Data feature:Standard.Database.Dialects.Feature.Feature define:(Standard.Database_Test_Suite.Comparison.Comparison_Case.Case_Builder -> Standard.Base.Any.Any) -> Standard.Database_Test_Suite.Comparison.Comparison_Case.Case_Group
- type Comparison_Case
    - Value name:Standard.Base.Data.Text.Text data:Standard.Database_Test_Suite.Comparison.Comparison_Case.Case_Data feature:Standard.Database.Dialects.Feature.Feature ordered:Standard.Base.Data.Boolean.Boolean operation:Standard.Base.Function.Function other:(Standard.Database_Test_Suite.Comparison.Comparison_Case.Case_Data|Standard.Base.Nothing.Nothing)=
    - run self get_table:(Standard.Database_Test_Suite.Comparison.Comparison_Case.Case_Data -> Standard.Base.Any.Any) -> Standard.Base.Any.Any
