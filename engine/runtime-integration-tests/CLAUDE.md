# engine/runtime-integration-tests

End-to-end JUnit and ScalaTest tests that run the whole engine (the compiler and
the interpreter) in a live polyglot context. Java tests live under
`src/test/java/org/enso/interpreter/`, Scala ones under `src/test/scala/`.
Compiler pass tests are here too, under
`src/test/scala/org/enso/compiler/test/`, not in `runtime-compiler`.

## Running

Run one or a few classes rather than the whole suite, which takes a long time:

```bash
sbt "runtime-integration-tests/testOnly org.enso.interpreter.test.EqualsTest"
sbt "runtime-integration-tests/testOnly org.enso.interpreter.test.EqualsTest -- --tests=testUncachedEqualsAcrossConversion"
sbt "runtime-integration-tests/testOnly org.enso.compiler.test.semantic.TypeSignaturesTest"
```

Tests run with Java assertions on (`-ea`), so Truffle's own checks, such as
"Node must be adopted by a RootNode", fire here.

## Writing tests

- An instrument test whose context sets
  `RuntimeOptions.INTERPRETER_RANDOM_DELAYED_COMMAND_EXECUTION` has every other
  edit and visualization attach held up, the first included, and each
  compilation after an edit: Note [Delays That A Test Asks For] in
  `HandlerFactoryMock` (`runtime-instrument-common`, test sources). Sequential
  execution leaves the order as it is, so turn it off too.
- `ContextUtils.createDefault()` (from `lib/java/test-utils`) as a `@ClassRule`
  gives a context that is already entered, so a test can call language-side
  nodes directly, including `SomeNode.getUncached()`.
- `ctxRule.createValue(expr, imports)` evaluates an Enso expression;
  `ctxRule.unwrapValue(value)` gets the runtime object behind it.
- Equality tests (`EqualsTest`, `EqualsConversionsTest`, `EqualsMultiValueTest`,
  `hash/HashCodeTest`) should cover both the cached node (through a
  `TestRootNode`) and `EqualsNode.getUncached()`: the uncached path runs
  different specializations and has diverged before (#67).
