## Enso Signatures 1.0
## module Standard.Database_Test_Suite.Database.Common.Design_Mode_Spec
- type Data
    - connection self -> Standard.Base.Any.Any
    - reset self -> Standard.Base.Any.Any
    - setup create_connection_fn:Standard.Base.Any.Any -> Standard.Base.Any.Any
    - table self -> Standard.Base.Any.Any
    - teardown self -> Standard.Base.Any.Any
    - values self -> Standard.Base.Any.Any
- add_specs suite_builder:Standard.Test.Suite.Suite_Builder prefix:Standard.Base.Data.Text.Text create_connection_fn:Standard.Base.Any.Any setup:Standard.Base.Any.Any -> Standard.Base.Any.Any
- add_write_operation_specs suite_builder:Standard.Test.Suite.Suite_Builder prefix:Standard.Base.Data.Text.Text create_connection_fn:Standard.Base.Any.Any -> Standard.Base.Any.Any
