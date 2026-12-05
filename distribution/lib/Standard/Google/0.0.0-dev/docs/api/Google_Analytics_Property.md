## Enso Signatures 1.0
## module Standard.Google.Google_Analytics_Property
- type Google_Analytics_Property
    - account self -> Standard.Base.Any.Any
    - create_time self -> Standard.Base.Any.Any
    - currency self -> Standard.Base.Any.Any
    - dimensions self credentials:Standard.Google.Google_Credential.Google_Credential= -> Standard.Base.Any.Any
    - id self -> Standard.Base.Any.Any
    - matching properties:Standard.Base.Data.Vector.Vector search:Standard.Base.Data.Text.Text limit:Standard.Base.Data.Numbers.Integer -> Standard.Base.Data.Vector.Vector
    - metrics self credentials:Standard.Google.Google_Credential.Google_Credential= -> Standard.Base.Any.Any
    - name self -> Standard.Base.Any.Any
    - time_zone self -> Standard.Base.Any.Any
    - to_display_text self -> Standard.Base.Any.Any
    - to_js_object self -> Standard.Base.Any.Any
    - to_text self -> Standard.Base.Any.Any
- Standard.Base.Metadata.Widget.from that:Standard.Google.Google_Analytics_Property.Google_Analytics_Property.type -> Standard.Base.Metadata.Widget
- Standard.Google.Google_Analytics_Property.Google_Analytics_Property.from that:Standard.Base.Data.Text.Text -> Standard.Google.Google_Analytics_Property.Google_Analytics_Property
- Standard.Google.Google_Analytics_Property.Google_Analytics_Property.from that:Standard.Base.Data.Vector.Vector -> Standard.Google.Google_Analytics_Property.Google_Analytics_Property
