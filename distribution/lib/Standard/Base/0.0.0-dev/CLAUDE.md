# Standard.Base

The foundational Enso standard library: core data types, I/O, networking, error
handling, and runtime utilities. Every other standard-library module imports
from `Standard.Base`. Most types here are imported automatically by
`from Standard.Base import all`.

## Main entry points

**Data types:** `Vector`, `Array`, `List`, `Map`, `Dictionary`, `Hashset`,
`Pair`, `Text`, `Numbers` (`Integer`, `Float`, `Decimal`), `Boolean`, `Nothing`,
`Date`, `Time_Of_Day`, `Date_Time`, `Duration`, `Range`, `Interval`.

**Collections & utilities:** `Ordering`, `Sort_Direction`, `Index_Sub_Range`,
`Locale`, `Encoding`, `Regex`.

**JSON & serialization:** `Json`, `JS_Object`, `parse_json`. XML is not here: it
is `Standard.XML`.

**I/O & file system:** `File`, `File_Format` (`JSON`, `Delimited`/CSV,
`Plain_Text`, …), `System.File`, `System.Process`, `System.Environment`.

**Networking:** `HTTP`, `URI`, `Email`, `Data.fetch`, `Data.post`.

**Error handling:** `Error`, `Panic`, common errors (`Missing_Argument`,
`Index_Out_Of_Bounds`, `Type_Error`, `Illegal_Argument`, …), `Problem_Behavior`.

**Runtime & reflection:** `Meta`, `Runtime`, `Random`, `Polyglot`, `Any`.

**Cloud:** `Enso_File`, `Enso_Secret`, `Enso_User`.

## Common usage

```
v = [1, 2, 3, 4, 5]
filtered = v.filter (x -> x > 2)
mapped = v.map (x -> x * 2)
total = v.fold 0 (+)

text = "foo, bar, baz"
parts = text.split ", "
trimmed = text.trim
ok = text.contains "bar"

table = Data.read "data.csv"

parsed = '[{"name":"Alice","age":30}]'.parse_json
first = parsed.first

result = "not a number".parse_integer.catch _-> 0
```

## Layout

- `src/Data/` — foundational types: `Vector`, `Array`, `Text`, `Numbers`,
  `Boolean`, `Date`/`Time`, `Map`, `Pair`, `Dictionary`, `Range`, `Interval`,
  `Json`, `Regex`.
- `src/System/` — file I/O, paths, environment, processes, file formats.
- `src/Errors/` — error type definitions, `Problem_Behavior`.
- `src/Network/` — HTTP, URI, Email.
- `src/Enso_Cloud/` — `Enso_File`, `Enso_Secret`, `Enso_User`.
- `src/Runtime/` — runtime utilities, contexts, debugging.
- `src/Meta/` — runtime type introspection.

## IDE entry points

- `Standard.Base.Metadata.Widget_Query.resolve_call` is the IDE's widget query
  (`src/Metadata/Widget_Query.enso`). It looks the method up exactly, by module,
  type and name, so static methods, extension methods and methods of `Any` get
  their own annotations. It answers
  `{"arguments":[[<name>,{"widget":…}|{"error":{"step","message"}}],…]}`, plus a
  `"columns"` block (`{<source>:{names,kinds,type_names}}`, `""` for the
  subject) when a resolved widget has a column picker: errors are results, one
  per argument, never a failed call. Each failure is logged once per engine
  process on the logger `Standard.Base.Metadata.Widget_Query` (WARN, with the
  cause chain and, for a panic, the stack), and each call is timed under
  `Standard.Base.Logging.Progress` (handle `Widget_Query.<type>.<method>`, the
  IDE's Performance timings). An error subject (a dataflow error as `value`, not
  `subject_is_type`) is the user's own error: every argument answers
  `{"widget":null}`, nothing is logged and no annotation runs. The GUI calls
  `resolve_call` for every widget query, by method pointer
  (`Standard.Base.Metadata.Widget_Query.resolve_call`, literal arguments, so
  nothing is compiled in the user's module); the one in-frame queries, the
  dropped file's `format` options and `Widget_Query.resolve_type` (a type's
  default widget, no subject), go through `Meta.call_module_method` (the first
  with the `Data` module as the value).
- **Resolvers: widgets that depend on the call.** An annotation that is a
  function, or a `Widget.Resolver f`, is a resolver
  (`src/Metadata/Widget_Resolver.enso`). Its **first** parameter receives the
  call's subject, under any name (a module function cannot take `self`); every
  other open parameter is either the name of an argument of the annotated
  method, **defaulted to `Nothing`** (a resolver is written for the argument not
  being set), or `search : Text = ""`, the text typed in the argument.
  Configuration is pre-applied in the annotation
  (`@query (make_table_name_selector add_custom=True)`) or the resolver is a
  lambda of the subject (`@term (table-> helper table add_text=True)`).
  `resolve_call` looks each dependency's value up through `uuids` (expression
  ids), applies the resolver to all its open parameters at once
  (`Widget_Resolver.apply`: applied one at a time, a call with only defaulted
  parameters left would run at once with their defaults), and answers
  `{"widget":…,"resolver":{"dependencies":["self",…],"searchable":…}}`. A
  dependency whose value is an error answers `"widget":null` with
  `"unavailable":{"dependency","message"}` and the resolver does not run (logged
  once at Info); a parameter that breaks the rule is the argument's error at
  step `"resolver"`, checked against `Meta.get_method_argument_names` (the
  method's parameters, `self` excluded); a run over 10 s is logged at Warning.
  Column pickers announce their sources the same way (`"self"` for the subject).
  `resolve_call` also takes `search`, `type_defaults` (JSON
  `{argument: type name}`: an argument with no annotation resolved through its
  type's default, which may be a resolver) and `revision` (unused, so the IDE
  can ask again), and echoes `search` and `revision` after `arguments` when they
  are set. **A widget never reads `cache`**: the old `cache`/`With_JSON_Cache`
  mechanism is gone. The compiler's `ResolverSignatureCheck` enforces the rule
  on annotations whose resolver is a lambda, a module method or a type's static
  method that says it gives a `Widget` (`lintEnso` fails the build);
  `Widget.from X` is checked only at run time.
- **Column pickers.** `Metadata.Column_Kind` (`Numeric`, `Textual`, `Logical`,
  `Date_Only`, `Date_And_Time`, `Time_Only`, `Other`; `of_value` for one value)
  is the broad kind of a column. `Widget_Columns`
  (`src/Metadata/Widget_Columns.enso`) is a table's column names, kinds and type
  names, read from its schema only, never its data (and, for a database, never
  by querying: see Database's `SQL_Type_Reference.known`). A table-like type in
  another library adds its own `Widget_Columns.from (that : X)`; Base knows
  none. The pickers are `Widget.Column_Name` (flags `expression`, `reference`,
  `extra`, `columns_first`), `Column_Names` (`regex`, `by_type`),
  `Column_Vector` and `Order_By` (`name_only`); every picker but `Order_By`
  takes `kinds` (which columns to offer), and every one takes `from` (the
  argument naming the table, default the subject). `Widget.column_sources` lists
  the `from` values a widget needs (inside nested widgets and `Union` kinds
  too), which is how `resolve_call` builds its `columns` block. In an annotation
  write `@columns (Widget.Column_Names)`: `@column ..Column_Name` does not
  resolve there (`resolve_call` answers
  ``Method `arguments` of type Unresolved could not be found.``). Table's
  annotations use the pickers (static `Widget.Column_Name …` values, no column
  names copied in); a grouped `Choice.Option` serialises its nested option
  values, pickers included, with their own `to_json`.
- **Widgets carry no display.** `Widget` constructors have no `display` or
  `label` (`Metadata.Display` is gone; `Choice.Option`'s `label` stays). Which
  arguments the node shows is the `arguments:` map in the method's doc front
  matter (`always`, `selected`, `when_modified`), beside `group` and `icon`;
  arguments with no default always show. The compiler's `ArgumentDisplayCheck`
  validates it and `lintEnso` fails the build on a mistake.
- **Type defaults.** A type's default widget is `Widget.from (that : X.type) …`
  in `X`'s own module. Group D, the types the GUI widgets now choose from, lives
  in `Metadata.enso` instead, because the conversion belongs to its target's
  (`Widget`'s) module, beside the constructors it returns: Boolean, Integer,
  Float, Number, Text, `Date`, `Date_Time`, `Time_Of_Day` (`Date_Input`,
  `Date_Time_Input`, `Time_Input`), `File`, `Writable_File` and `Enso_Secret`.
  Prefer the type's own module for any other type. **Annotate an argument (`?` /
  `@`) only to override its type default**: an annotation that repeats the
  default is redundant and was removed from the standard library. Extra
  defaulted arguments are tweaks
  (`Widget.from Filter_Condition include_text=False`).
  `Standard.Base.Metadata.Widget_Query.resolve_type` answers it for the GUI
  (`{"widget":…}`, `{"widget":null}` for a type with no conversion, or an
  `{"error":{"step":"lookup"|"type_default","message"}}`); a call in a node's
  frame is
  `Meta.call_module_method 'Standard.Base.Metadata.Widget_Query' 'resolve_type' [] '<qualified type name>'`.
  A default that needs the call (group C: `Simple_Expression`,
  `Generate_Rows_Range`, the Google Analytics filters, `DuckDB_GeoFormat`) is a
  `Widget.Resolver`: `resolve_type` answers `{"widget":null,"resolver":{…}}` for
  it, and `resolve_call` runs it for an argument named in `type_defaults`, where
  its dependencies are not checked against the call (one the call lacks is
  `Nothing`), or for an annotation `Widget.from X`, which is checked like any
  resolver.
- **Unions.** A declared union (`Integer | Nothing`) needs nothing: the IDE
  composes its widget from the members' type defaults and shows a kind picker.
  Use `Widget.Union kinds include_nothing` (kinds are `[label, widget]` pairs)
  only in an annotation or a type default that wants a picker of its own.
  `Widget.Regex_Input` is the default widget of `Regex`
  (`Widget.from (that : Regex.type)`): the IDE edits the pattern and writes
  `regex '…'`. **A conversion `B.from (that : A)` makes A no kind of its own in
  a union with B, when B has a widget**: `Text | File` shows only File
  (`File.from (that : Text)`), while `Text | Regex` keeps both kinds (there is
  no `Regex.from (that : Text)`) and `URI`, which has no widget, absorbs
  nothing. Add the conversion only when A really is accepted wherever B is.
- `Meta.get_method_annotation`, `Meta.find_type_or_module` and
  `Meta.call_module_method` are for the IDE only (`private: true`); do not use
  them in library code.
- `Meta.call_module_method` is how an expression evaluated in a user's module
  reaches a library's entry point without importing the library. It applies the
  method to the value and all its arguments in one call
  (`CallModuleMethodNode`), and `value` is `@AcceptsError`: an error value goes
  to the method, which decides what it means (`resolve_call` answers no
  widgets).
- `Meta.Type.find` prefers a module to a type of the same name:
  `Standard.Table.Table.Table` finds the module. `Meta.find_type_or_module` asks
  for the type first and falls back to the module; a name that is neither is a
  `No_Such_Type` error (as is an unknown type in `Meta.get_method_annotation`
  and `Meta.get_method_argument_names`), which `Widget_Query` reports at step
  `"lookup"`.

## Things to avoid in generated code

- `advanced: true` entities — these are escape hatches the IDE searcher hides.
  Use the regular API.
- Direct `polyglot java import` of internal classes — only the stdlib should
  reach across the polyglot boundary.
- `files.map Data.read` followed by a `union` — use
  `Data.read_many (Data.list "<dir>" name_filter="*.csv")` (or a Vector, Column
  or Table of paths). It unions the files into one table with a `Path` column
  and turns a failing file into a warning; `return=..With_New_Column` keeps one
  row per file instead.

## Doc comments

Doc comments follow the house style in the wiki's
[Style-Guide-Enso-Docs](https://github.com/jdunkerley/enso/wiki/Style-Guide-Enso-Docs):
a one-sentence summary, `## Arguments` bullets, and `## Examples` that paste
into the graph as nodes. The docs-site generator checks it for the modules in
`STYLE_CHECKED_MODULES` in `docs-site/generator/src/style.ts`; today that is
`Standard.Base.Data.Time.Date`, `Standard.Base.Data.Time.Date_Range`,
`Standard.Base.Data.Time.Date_Time`, `Standard.Base.Data.Time.Duration`,
`Standard.Base.Data.Time.Period` and `Standard.Base.Data.Time.Time_Of_Day`
(`src/Data/Time/Date.enso` is the worked example). When you convert another
module, add it to that list in the same PR.

Every example of a function states what it returns, after its code (never in a
comment of the code), and `check-examples` runs it and compares (see
`docs-site/CLAUDE.md`, "What an example states"):

````
```
      date = Date.new 2020 12 23
```

Returns a Date

      2020-12-23
````

`Returns a Date, such as` for a value that differs from run to run;
`Returns an error` and its message or type; `Prints …` or `Writes …` where there
is nothing to return. One example, one result.

## Where to read more

- `src/Main.enso` — full public API list.
- `src/Data/Vector.enso` — vector methods (`map`, `filter`, `fold`, `zip`, …).
- `src/Data/Text.enso` — string operations.
- `src/Data/Numbers.enso` — numeric types and methods.
- `src/System/File.enso` — file operations.
- `test/Base_Tests/src/` — extensive working examples.
