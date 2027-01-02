## Enso Signatures 1.0
## module Standard.Database.Internal.IR.Operation_Metadata
- type Column_From_Data_Metadata
    - Value
- type Date_Period_Metadata
    - Value period:(Standard.Base.Data.Time.Date_Period.Date_Period|Standard.Base.Data.Time.Time_Period.Time_Period) input_value_type:Standard.Table.Value_Type.Value_Type
- type Row_Number_Metadata
    - Value groupings_count:Standard.Base.Data.Numbers.Integer
- type Window_Metadata
    - Value partition_count:Standard.Base.Data.Numbers.Integer running:Standard.Base.Data.Boolean.Boolean
- type Safe_Cast_Metadata
    - Value source:Standard.Table.Value_Type.Value_Type target:Standard.Table.Value_Type.Value_Type
