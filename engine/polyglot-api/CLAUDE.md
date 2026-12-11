# engine/polyglot-api

The **wire format** crossing the Truffle language ↔ embedder boundary. Message
types here flow between `language-server/` (embedder-side) and the
`RuntimeServerInstrument` inside `runtime/`.

Every wire message here (the types that cross the boundary) must be:

- **Serializable** by the jsoniter codec in `runtime/serde/ApiSerde.scala`. It
  is derived at compile time from the sealed `Api` hierarchy (configured in
  `polyglot-api-macros`' `SerdeConfig`), so a new message needs no registration
  beyond a `@named("…")` discriminator on each new case class that extends a
  sealed `Api` trait. `enso-persistance` (`@Persistable`) is not used here; it
  serializes the compiler's IR caches. After editing `Runtime.scala`, an
  incremental compile can fail inside the macro (`head of empty list`):
  `polyglot-api/clean` fixes it.
- **Truffle-safe.** No references to `TruffleLanguage`/`Node` subclasses; no
  capturing of `Value`s.
- **Stable.** Removing or renaming a field breaks wire compat for in-flight
  sessions and for IR caches.

The exceptions are two JSON helpers that are not wire messages. `SuggestionJson`
is the one JSON form of `Suggestion`: the language server's `search/*` wire form
and a library's `catalogue.json` (`LibraryCatalogue`) both use it (circe,
`provided`, as in `pkg`). Change it and both change.

## Companion crate

`polyglot-api-macros/` — the jsoniter configuration (`SerdeConfig`) and the
custom codecs (`File`, …) that `ApiSerde` uses.

## Naming

Messages are namespaced by domain (Runtime, Api, Suggestions, Expressions, …).
One message type per concern — don't bundle.
