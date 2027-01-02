## Enso Signatures 1.0
## module Standard.Database.Internal.Common.Regex_Translation
- escape_backslashes replacement:Standard.Database.SQL.SQL_Builder -> Standard.Database.SQL.SQL_Builder
- map_text value:Standard.Database.SQL.SQL_Builder change_text:(Standard.Base.Data.Text.Text -> Standard.Base.Data.Text.Text) change_sql:(Standard.Database.SQL.SQL_Builder -> Standard.Database.SQL.SQL_Builder) -> Standard.Database.SQL.SQL_Builder
- pattern_to_match pattern:Standard.Base.Data.Text.Text -> Standard.Base.Data.Text.Text
- translate_groups whole_match:Standard.Base.Data.Text.Text pattern:Standard.Base.Data.Text.Regex.Regex replacement:Standard.Database.SQL.SQL_Builder -> Standard.Database.SQL.SQL_Builder
