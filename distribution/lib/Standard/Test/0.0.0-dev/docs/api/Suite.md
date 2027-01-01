## Enso Signatures 1.0
## module Standard.Test.Suite
- type Suite
    - group_names self -> Standard.Base.Any.Any
    - print_all self -> Standard.Base.Any.Any
    - run_with_filter self filter:(Standard.Base.Data.Text.Text|Standard.Base.Nothing.Nothing)= should_exit:Standard.Base.Data.Boolean.Boolean= output:(Standard.Base.Data.Text.Text -> Standard.Base.Nothing.Nothing)= group_filter:(Standard.Base.Data.Text.Text|Standard.Base.Nothing.Nothing)= -> (Standard.Base.Data.Boolean.Boolean|Standard.Base.Nothing.Nothing)
- type Suite_Builder
    - group self name:Standard.Base.Data.Text.Text fn:((group_builder:Standard.Test.Group.Group_Builder) -> Standard.Base.Any.Any) ~pending:(Standard.Base.Data.Text.Text|Standard.Base.Nothing.Nothing)= -> Standard.Base.Any.Any
    - with_pending_override self pending_override:(Standard.Base.Data.Text.Text -> (Standard.Base.Data.Text.Text|Standard.Base.Nothing.Nothing) -> (Standard.Base.Data.Text.Text|Standard.Base.Nothing.Nothing)) -> Standard.Test.Suite.Suite_Builder
