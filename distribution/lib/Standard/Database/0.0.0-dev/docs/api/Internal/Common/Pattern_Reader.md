## Enso Signatures 1.0
## module Standard.Database.Internal.Common.Pattern_Reader
- type Opened
    - Captured
    - Look_Around
    - Plain
- type Pattern_Group
    - Value name:(Standard.Base.Data.Text.Text|Standard.Base.Nothing.Nothing) is_outer:Standard.Base.Data.Boolean.Boolean in_look_around:Standard.Base.Data.Boolean.Boolean
- type Pattern_Reader
    - captures_in_look_around self -> Standard.Base.Data.Boolean.Boolean
    - has_nested_sets self -> Standard.Base.Data.Boolean.Boolean
    - map_parts self change:(Standard.Base.Data.Text.Text -> Standard.Base.Data.Text.Text) -> Standard.Base.Data.Text.Text
    - mixes_lazy_and_greedy self -> Standard.Base.Data.Boolean.Boolean
    - portable self as_java:Standard.Base.Data.Boolean.Boolean= -> Standard.Base.Data.Text.Text
    - read pattern:Standard.Base.Data.Text.Text -> Standard.Database.Internal.Common.Pattern_Reader.Pattern_Reader
- type Reading
    - Value open:(Standard.Base.Data.Vector.Vector Standard.Database.Internal.Common.Pattern_Reader.Opened) groups:(Standard.Base.Data.Vector.Vector Standard.Database.Internal.Common.Pattern_Reader.Pattern_Group)
    - capture self name:Standard.Base.Any.Any -> Standard.Base.Any.Any
    - open_group self kind:Standard.Base.Any.Any -> Standard.Base.Any.Any
