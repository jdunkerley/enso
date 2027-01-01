# engine/runtime-parser

Java side of the parser: `EnsoParser` calls the Rust parser (JNI) and `TreeToIr`
translates its `Tree` into the compiler IR (`org.enso.compiler.core.ir`). The IR
classes are generated: a class annotated `@GenerateIR` extends a `…Gen`
superclass that `runtime-parser-processor` writes from its `@GenerateFields`
constructor.

## Conventions

- **Unsupported syntax becomes an IR error, not an exception.** `TreeToIr`
  returns `translateSyntaxError(tree, reason)` or throws `translateEntity(…)` (a
  `SyntaxException` that a caller turns into the error IR). A reason with a
  fixed message is a singleton class in `ir/expression/errors/Syntax.java`
  (`EmptyParentheses`, `TypeContextUnsupported`, …), so tests can compare it by
  identity.
- **A part that is missing is one, too.** In code that is only half typed, most
  parts of a `Tree` can be `null` (`0x`, `if x then`), and the IR's constructors
  throw on a missing child. Make a syntax error at the place. What is overlooked
  is caught at its line and logged (Note [The Last Net Under The Translation]),
  and `HalfTypedCodeTest`, which translates random edits of a program, fails on
  it. Run that with more texts (`RANDOM_EDITS`, `SEED`) after a change to
  `TreeToIr` or to the parser's trees.
- **IR persistance ids are explicit.** `ir/IrPersistance.java` registers each
  persisted IR class with `@Persistable(clazz = …, id = N)`. Not every IR class
  is persisted: a class only needs it if it can survive the compiler passes, and
  writing a cache that holds one that is missing fails with
  `No persistance for …` (#495: `Type.Ascription`, which `TypeSignatures` keeps
  when it is the last line of a block). Every `Warning` needs it
  (`IrPersistanceTest.everyWarningIsPersisted`; Note [Warnings In The IR Caches]
  in `Warning.java`). Removing one does not shift the others; do not reuse a
  freed id. IR caches are keyed by the engine version
  (`BuildVersion.ensoVersion()`), so there is no separate cache version to bump.
- **`T in Ctx` in a type is a syntax error** (`Syntax.TypeContextUnsupported`);
  the `Type.Context` IR node was removed. `in` itself is not reserved.
- **`ProgramText` tells whether two texts are the same program** (they differ in
  comments, documentation and blank lines only). What the parser adds to its
  trees counts as a difference until somebody decides otherwise, and
  `ProgramTextTest` fails until then. If `TreeToIr` comes to read something that
  it leaves out (a line break, documentation), it has to count that.

## Tests

`EnsoParserTest` (in `src/test`) compiles snippets straight to IR:
`sbt runtime-parser/test`.
