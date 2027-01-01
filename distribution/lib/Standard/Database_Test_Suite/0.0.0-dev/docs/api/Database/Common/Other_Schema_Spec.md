## Enso Signatures 1.0
## module Standard.Database_Test_Suite.Database.Common.Other_Schema_Spec
- type Data
    - Value ~data:Standard.Base.Any.Any
    - connection self -> Standard.Base.Any.Any
    - name self -> Standard.Base.Any.Any
    - other self -> Standard.Base.Any.Any
    - other_rows self -> Standard.Base.Any.Any
    - own self -> Standard.Base.Any.Any
    - own_rows self -> Standard.Base.Any.Any
    - reset self -> Standard.Base.Any.Any
    - rows self table:Standard.Base.Any.Any -> Standard.Base.Any.Any
    - schema self -> Standard.Base.Any.Any
    - setup create_connection_fn:Standard.Base.Any.Any -> Standard.Base.Any.Any
    - teardown self -> Standard.Base.Any.Any
- add_specs suite_builder:Standard.Test.Suite.Suite_Builder prefix:Standard.Base.Data.Text.Text create_connection_fn:Standard.Base.Any.Any default_connection:Standard.Base.Any.Any -> Standard.Base.Any.Any
- quoted connection:Standard.Base.Any.Any name:Standard.Base.Any.Any -> Standard.Base.Any.Any
- untouched_other -> Standard.Base.Any.Any
- untouched_own -> Standard.Base.Any.Any
