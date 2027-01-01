# engine/runtime-compiler

The compiler: `Compiler`, the pass pipeline (`Passes.scala`) and the passes in
`org.enso.compiler.pass` (`desugar`, `resolve`, `analyse`, `lint`, `optimise`).
The IR itself lives in `engine/runtime-parser`.

## Conventions

- **A new IR node has to be handled in several passes.** Typing-related nodes
  (`Type.Ascription`, `Type.Error`, `type.Set.*`) are built by
  `pass/resolve/TypeFunctions.scala` from applications of the operator names in
  its `knownTypingFunctions` (`Type.Function` by `TreeToIr.translateType`),
  walked by `pass/analyse/DataflowAnalysis.scala`, and read by
  `pass/analyse/types/TypeCheckAlgorithm.java`. Grep for an existing node's name
  to find every site.
- **A function type's parameter may carry a label**: `(item : Any) -> Any`. The
  label is descriptive only (no run-time check, never looked up). It is data on
  the IR node, `Type.Function.labels` (`labelOf(i)`), set where `TreeToIr`
  builds the function type; the parameter itself is the bare type. So no pass
  that walks a type needs a special case. Only the renderers read it
  (`SuggestionBuilder`, `DocsUtils`). Note [Named Parameters In Function Types]
  in `Type.java`.
- **`pass/lint/ArgumentDisplayCheck`** (`Warning.ArgumentDisplay`) checks the
  `arguments:` map of a definition's doc front matter (block form only): an
  unknown argument, an argument without a default, an unknown value (not
  `always`, `selected`, `when_modified`) or the flow form `{a: b}` is a warning.
  The standard library build runs `lintEnso` with `-Werror`, so a warning fails
  it. A doc on the first definition of a module without imports is the module's
  doc and is not checked.
- **`pass/lint/ResolverSignatureCheck`** (`Warning.ResolverSignature`) checks
  widget resolvers, the functions given as an argument's annotation: past the
  first (the subject), every open parameter must be an argument of the annotated
  method defaulted to `Nothing`, or `search` (a `Text` defaulted to `""`). Only
  an annotation that names a parameter of the definition is checked. It reads a
  lambda's parameters, or those of the method the annotation's head resolves to:
  a module method, or a static method on a type that says it gives the library's
  `Widget` (types are compared by what they resolve to in the module's bindings,
  not by spelling) (`Type.method` or `Module.Type.method`; looked up in the
  type's module only). A method's parameters are those of its whole lambda chain
  (another module's may not be consolidated yet), minus those the annotation
  applies. It runs on users' projects and is quiet when unsure: a method with
  every open parameter defaulted (it is the widget itself), parameters with a
  repeated name, constructors, instance methods, conversions (`Widget.from`),
  extension methods declared outside the type's module and re-exported types. An
  application whose head is a lambda is reported as a computed resolver. The
  warning is attached to the method or constructor (annotations live in
  metadata, which diagnostics reporting does not walk) at the annotation's
  location. `lintEnso` runs it with `-Werror`, test projects included.
- Pass metadata that goes into IR caches is registered in
  `pass/analyse/PassPersistance.java` with explicit `@Persistable` ids.
- **`X.type` names X's eigentype in a type position** (a conversion's source, an
  ascription). `pass/resolve/EigentypeReference.java` resolves it once to a
  `BindingsMap.Resolution` of X with `isEigentype = true`; read the flag (or
  `Resolution.referencedName`), never the name's spelling. Note [Eigentype
  References] lists the consumers. Static analysis types an `X.type` ascription
  as the type object `X` (`TypeResolver`), but does not match a conversion from
  one: `StaticModuleScope` accepts an `ATOM_EIGEN_TYPE` source so the module
  still builds, but `MethodTypeResolver.findConversion` looks sources up as atom
  types only, so a conversion from a type object is never found statically (no
  inference for `W.from X`, rather than a wrong one).
- **`from project.X export Z` exports what `X` exports as `Z`**, while the
  import behind it has the module `X` as its target. `ExportsResolution` looks
  each name up, and `ExportSymbolAnalysis` reports those that `X` does not have.
  Both need `X` first: modules are sorted so that one comes after what it
  exports, those from bindings caches and the others together. A name exported
  as two things keeps the first and is an error at the second (Note [Two Exports
  Of One Name] in `ExportsResolution`).
- **A lint here warns in users' projects too.** When it is not sure, it stays
  quiet.

## Tests

`sbt runtime-compiler/test` runs only the small unit tests in `src/test`. Most
pass tests (`…MegaPass`, `SugaredTypeFunctionsTest`, `TypeSignaturesTest`, …)
live in `engine/runtime-integration-tests`.
