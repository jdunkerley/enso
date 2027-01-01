## Enso Signatures 1.0
## module Standard.Table.Refined_Types.Date_Column
- type Date_Column
    - add_work_days self days:(Standard.Table.Column.Column|Standard.Base.Data.Numbers.Integer)= holidays:((Standard.Base.Data.Vector.Vector Standard.Base.Data.Time.Date.Date)|Standard.Table.Column.Column)= -> (Standard.Table.Column.Column&Standard.Base.Any.Any)
    - end_of_month self -> (Standard.Table.Column.Column&Standard.Table.Refined_Types.Date_Column.Date_Column)
    - first_of_month self -> (Standard.Table.Column.Column&Standard.Table.Refined_Types.Date_Column.Date_Column)
    - first_of_week self first_day:Standard.Base.Data.Time.Day_Of_Week.Day_Of_Week= -> (Standard.Table.Column.Column&Standard.Table.Refined_Types.Date_Column.Date_Column)
    - work_days_until self end:(Standard.Table.Column.Column|Standard.Base.Data.Time.Date.Date) holidays:((Standard.Base.Data.Vector.Vector Standard.Base.Data.Time.Date.Date)|Standard.Table.Column.Column)= include_end_date:Standard.Base.Data.Boolean.Boolean= -> (Standard.Table.Column.Column&Standard.Base.Any.Any)
