## Enso Signatures 1.0
## module Standard.Database_Test_Suite.Comparison.Known_Difference
- type Known_Difference
    - Value case_name:Standard.Base.Data.Text.Text databases:(Standard.Base.Data.Vector.Vector Standard.Base.Data.Text.Text) reason:Standard.Base.Data.Text.Text memory:Standard.Base.Data.Text.Text database:Standard.Base.Data.Text.Text
    - claimed feature:Standard.Base.Data.Text.Text databases:(Standard.Base.Data.Vector.Vector Standard.Base.Data.Text.Text) -> Standard.Database_Test_Suite.Comparison.Known_Difference.Known_Difference
    - is_bug self -> Standard.Base.Data.Boolean.Boolean
    - is_refusal self -> Standard.Base.Data.Boolean.Boolean
    - refused case_names:(Standard.Base.Data.Vector.Vector Standard.Base.Data.Text.Text) databases:(Standard.Base.Data.Vector.Vector Standard.Base.Data.Text.Text) reason:Standard.Base.Data.Text.Text -> (Standard.Base.Data.Vector.Vector Standard.Database_Test_Suite.Comparison.Known_Difference.Known_Difference)
