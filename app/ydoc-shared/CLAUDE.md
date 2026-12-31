# ydoc-shared

Types and primitives shared between `ydoc-server` and its clients (GUI,
inspect). **Also owns the in-browser Enso AST module.**

## What lives here

- `src/ast/` — The Enso AST as used on the client. Parsing happens via the Rust
  parser compiled to WASM (`rust-ffi` package). This AST is the _authoritative_
  structural representation for the GUI — the project-view binds reactive Vue
  state to it. Exported as `ydoc-shared/ast`.
- `src/languageServer.ts` + `src/languageServer/`,
  `src/languageServerTypes.ts` + `src/languageServerTypes/` — Type definitions
  and client helpers for the Enso LS JSON-RPC protocol.
- `src/yjsModel.ts` — The canonical Yjs document shape used for a single opened
  module (text + metadata + awareness).
- `src/binaryProtocol.ts` — Custom binary framing used on top of Yjs (metadata
  round-tripping without flattening to text).
- `src/ensoFile.ts` — `.enso` file format helpers (on-disk representation
  reconstructed client-side).
- `src/ydocControl.ts` — the `ydoc:control` channel's messages (the GUI's
  `flush` request, the server's `flushed` answer), the server's deadline, and
  the state-vector and delete-set helpers; `src/moduleFlusher.ts` — the client's
  end of `flush` (the GUI re-exports it). See `app/ydoc-server/CLAUDE.md`
  ("Control channel").
- `src/changesSeen.ts` — how the GUI tells the ydoc server which of its changes
  of a module it has, in the module's document (Note [The GUI Says Which Changes
  It Has]).
- `src/uuid.ts`, `src/util/` — small helpers.
- `parser-codegen/` — scripts/inputs that derive some of the AST TS types from
  the Rust parser's metamodel. Re-run when the parser output format changes.

## WASM dependency

The AST module depends on `rust-ffi` (`workspace:*`). Changes to
`lib/rust/parser/` that touch the metamodel propagate here via the WASM build;
don't forget to rebuild the FFI package (`corepack pnpm run -r compile` from
repo root).

## Exports

Entry points in `package.json`:

- `ydoc-shared/ast` → `src/ast/index.ts`
- `ydoc-shared/<name>` → `src/<name>.ts` for any top-level file

Import by the most specific subpath available — don't import `ydoc-shared` with
a bare specifier.

## Test

Vitest only (`pnpm run test:unit`). Tests live in `src/__tests__/`.

## Gotchas

- **Two edits made at once are merged field by field**, and a node is held in
  two places (a field of its parent, and its own `parent`), so a merge can take
  one from each edit. `MutableModule` puts the tree right before its observers
  see the change (Note [One Owner For Each Node] in `src/ast/ownership.ts`), in
  the same way on every client: keep it a function of the document alone (no
  random ids, no order of a `Y.Map`'s entries). It mends the tree, not the text:
  where both edits changed one field, a block's list of lines among them, one of
  them is still lost.
- **Undo a module's edits with `NodesUndoManager`**, not `Y.UndoManager`: with
  another client's edits merged in, the latter can delete nodes that are in use,
  and leave a field with no value (a block without its lines). It relies on how
  Yjs works inside (listed at the class): run `ownership.test.ts` and the GUI's
  undo tests at every update of Yjs.
- **Yjs client ids below `LOWEST_EDIT_CLIENT_ID` (`src/clientIds.ts`) are for
  repairs**, which so give way to edits. A module's document gets another id if
  it has a lower one when an edit begins, so a test that sets `clientID` to
  decide which edit wins starts there.

- `xxHash128` (`src/ast/ffi.ts`, `hash-wasm`) hashes are stored in the Yjs doc
  (a function's `docLineMarkdownHash`) and compared by the GUI and the Node ydoc
  server, which both use this function. The engine-hosted ydoc server had a JVM
  twin (`lib/java/ydoc-polyfill`, #394); it is gone.

- Closing a `YjsChannel` is final: it stops observing its `Y.Array`, and a later
  `subscribe` on it never hears another message. `YjsTransport` therefore takes
  a fresh channel when it connects again after `close`, and `YjsServerTransport`
  hands the Language Server a new channel pair on every `connect` and closes the
  old pair on `close` (#143). Keep that shape for any new channel-backed
  transport.
