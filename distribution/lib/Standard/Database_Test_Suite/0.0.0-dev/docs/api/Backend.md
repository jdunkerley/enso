## Enso Signatures 1.0
## module Standard.Database_Test_Suite.Backend
- type Backend
    - In_Memory
    - Value name:Standard.Base.Data.Text.Text connect:Standard.Base.Any.Any temporary_tables:Standard.Base.Data.Boolean.Boolean= persistent_connections:Standard.Base.Data.Boolean.Boolean= known_failures:Standard.Base.Data.Vector.Vector= run_advanced_edge_cases:Standard.Base.Data.Boolean.Boolean= parts:Standard.Base.Data.Vector.Vector= is_integer_type:Standard.Base.Any.Any= extra_pending:Standard.Base.Data.Vector.Vector= known_differences:Standard.Base.Data.Vector.Vector=
    - has_known_issue self issue:Standard.Database_Test_Suite.Known_Issue.Known_Issue -> Standard.Base.Data.Boolean.Boolean
    - pending_entries self -> (Standard.Base.Data.Vector.Vector Standard.Database_Test_Suite.Pending.Pending)
    - prefix self -> Standard.Base.Data.Text.Text
