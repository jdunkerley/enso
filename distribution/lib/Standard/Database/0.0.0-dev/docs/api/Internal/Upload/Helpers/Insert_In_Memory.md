## Enso Signatures 1.0
## module Standard.Database.Internal.Upload.Helpers.Insert_In_Memory
- attach_cut_time_warning upload_status:Standard.Base.Any.Any result:Standard.Base.Any.Any -> Standard.Base.Any.Any
- check_load_losses source_table:Standard.Table.Table.Table target:Standard.Base.Any.Any ~action:Standard.Base.Any.Any -> Standard.Base.Any.Any
- check_load_types source_table:Standard.Table.Table.Table target:Standard.Base.Any.Any ~action:Standard.Base.Any.Any -> Standard.Base.Any.Any
- insert_in_memory_rows connection:Standard.Base.Any.Any table_name:Standard.Base.Any.Any source_table:Standard.Table.Table.Table column_types:Standard.Base.Data.Vector.Vector num_rows:Standard.Base.Any.Any -> Standard.Base.Any.Any
