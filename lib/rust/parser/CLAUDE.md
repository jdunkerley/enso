# enso-parser

The Enso language parser. Produces the AST consumed by every component of the
toolchain — the engine (via JNI + generated Java types), the GUI (via WASM), and
debug/analysis tooling.

## Pipeline (read `src/lib.rs` module docs for the full story)

1. **Lex** — `src/lexer.rs` produces `Token`s.
2. **Build macro registry** — hardcoded macros (`if…then…else`, lambda
   `\ … -> …`, `case`, imports, etc.) are registered into a `SegmentMap`.
   Parentheses are not macros: the lexer emits them as group delimiters. There
   is no user-defined macro support, and no macro has a left-hand prefix.
3. **Split by macro segments** — token stream is segmented based on macro
   trigger tokens; nesting is hierarchical.
4. **Resolve segment patterns** — tokens are partitioned between each macro's
   last segment and its parent.
5. **Emit AST** — `src/syntax/tree/` is the final `Tree` structure.

## Subcrates

Each has its own `CLAUDE.md`:

- `jni/` — `cdylib` loaded by the engine's JVM (`libenso_parser.so` / `.dll` /
  `.dylib`). Thin FFI surface.
- `generate-java/` — Binary that reflects the parser AST (via `enso-reflect`)
  and generates Java classes + deserializers. Rerun when AST changes.
- `debug/` — CLI + S-expression dump for inspecting parser output. `debug/fuzz/`
  contains fuzz targets.
- `macros/` — `proc-macro` crate used only by the parser itself.
- `schema/` — Writes the AST's metamodel as JSON for external tools.
- `src/syntax/tree/visitor/` — Derive-macro crate (optional, via `debug`
  feature) that generates visitor boilerplate over the `Tree` type.

## Snippet queries

`src/queries.rs` answers the small questions the GUI asks about a snippet
(`is_ident_or_operator`, `self_arg_separator`, `is_numeric_literal`). Both
bindings call it — WASM (`app/rust-ffi`) and JNI (`jni/`) — so keep the logic
there rather than in either binding.

## No text may make it panic

A user who types passes through many texts that are no program. A panic (a
`debug_assert!` too, in a dev build) must therefore not depend on the text, only
on a bug here. The JNI binding turns a panic into a syntax error
(`enso_parser::unparsed`; Note [A Panic Must Not Reach The JVM] in `jni/`), but
the WASM one cannot: `wasm32-unknown-unknown` has `panic=abort`, so the GUI gets
a JavaScript exception, and the shadow stack of the call is never given back
(some hundred panics and every call fails). `debug/tests/random_edits.rs` looks
for such texts; run it with more texts after a change to the lexer or to
`src/syntax/expression`.

## Feature flags

- `debug` — enables the visitor derive crate; required for `parser-debug` and
  the generate-java pipeline.
- `nightly` — unlocks bench/test code that requires nightly features.

## AST as a contract

The parser's AST is **the** source of truth for:

- Engine Java types (regenerate via `generate-java`).
- Client-side TypeScript AST (derived via `app/ydoc-shared/parser-codegen/` and
  consumed from the WASM build in `app/rust-ffi/`).

Any breaking change to the AST rippled into both targets. Ship changes as a
single coordinated set: parser → regenerate Java → rebuild WASM → update
consumers.

## Testing

- Unit tests in `src/` via `#[cfg(test)] mod tests`.
- Snapshot-style tests in `debug/` via `insta`.
- Random edits of a program, the same in every run:
  `debug/tests/random_edits.rs`.
- Fuzzing in `debug/fuzz/`.

## Non-WASM vs WASM

Dev/test deps differ by target (see `Cargo.toml`): host builds use `rand` +
`enso-metamodel` tests; WASM builds use `wasm-bindgen-test`.
