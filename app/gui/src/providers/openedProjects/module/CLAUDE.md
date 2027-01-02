# src/providers/openedProjects/module/

The module store (`module.ts`, the open project's `Main.enso` as an AST) and the
import logic (`imports.ts`).

- `requiredImports` is what a suggestion entry needs; `addMissingImports` adds
  them, skipping covered and conflicting ones.
- **A name is a type or the module that defines it, never both** (#1179), and
  two imports that give one name to two things do not compile. So `covers` never
  takes everything of a library (or its type `Matrix`) for the module
  `Standard.Image.Matrix`, except for the module's extension methods
  (`forExtensions`), which no code reaches by the module's name. A function
  beside the type of its module (`pair` of `Standard.Base.Data.Pair`) is
  imported and called by its own name: write a static entry with
  `staticEntryCode`, not `entryDisplayPath`. Where the project imports the
  module and a type of it is needed, `addMissingImports` adds nothing and, given
  the code, names the type through the module (`Matrix.Matrix.zeros`,
  `nameThroughModule`).
- `requiredImportsForTypeName` turns a widget option's `requires` (a type's
  qualified name, from the format dropdowns since #489) into the imports it
  needs: the suggestion entry (a catalogue entry counts), else the type its own
  library declares, else nothing (logged).
- `importedLibraries` is the set of libraries the module's imports name; the
  component browser ranks their entries first while searching.
- `addWrittenImports` (`writtenImports.ts`, `module.addMissingImportLines`) adds
  import lines that come with pasted code, of any form (`as`, `import all`,
  several names). It compares entities, not paths:
  `from Standard.Base import all` covers the path a type is defined at. A type
  and the module that defines it are two entities with one name (`Maybe.Maybe`),
  and the same path can name both: `import Standard.Image.Matrix` is the module,
  `from Standard.Image import Matrix` the type. The type serves an import of its
  module only when the pasted code asks the name for nothing but the type's
  members. The module's own types go before its named imports, and these before
  any `import all`, as in the engine. A name that means something else in the
  module is left out and returned (the paste shows a toast, `leftOutMessage`).
  `canAddImport` says whether all that a line names is known and public.
- `missingImports` is the unresolved-name detector: the capitalised names a
  piece of code uses that no import covers, looked up among the suggestion
  database's types and then among the types the installed libraries declare
  (`public-types:` in their `package.yaml`, from the language server's
  `library/listPublicTypes`, loaded by the suggestion database store), which is
  how it finds a library the engine has not loaded. `addDetectedImports` runs it
  in an edit, so the imports are one undoable step with the change. It runs when
  a node's expression is committed (`graph.ts` `setNodeContent`,
  `nodeCreation.ts`), when a dropdown value without an entry is applied
  (`WidgetSelection/tags.ts`), and once when the module opens, after the
  suggestion database and the declared types have loaded (`importsAddedOnOpen`,
  shown by `GraphEditor/toasts.ts` only when imports were added). The code
  editor is not hooked: the next open covers its edits.
- Design:
  `docs/superpowers/specs/2026-10-30-postgres-sqlite-libraries-design.md`
  (section 3 and its Amendments).

`undoManager.holdStep()` (`undoHold.ts`) keeps every change until its returned
function is called in one undo step, however long the pauses (a visualization
resize drag, with the pushes it causes); call the function, or every later
change joins the step.

`undoManager.undoAbove(floor)` / `redoAbove(floor)` (`undoHold.ts`) undo or redo
the top step without being able to reach the `floor` lowest steps of the stack:
a plain `Y.UndoManager.undo()` keeps popping past a step that changes nothing
(one an untracked change already reverted) into the step below. They take the
lower steps off the stack for the call and put them back, then read the
`canUndo` / `canRedo` status again. The MCP edit session uses them, so that an
agent's `undo` never reaches the user's steps (`$/project-view/mcp/CLAUDE.md`,
"History").

## Carrying the module over a session replacement (#604)

When the project's ydoc server session is replaced, `reconnectProject`
(`$/providers/openedProjects`) makes the stores again. Before the old ones go it
takes `carryOverSnapshot()`: the module's text (`T_old`), its node metadata
(position, visualization, colour, display mode) with each AST's external id and
printed place (`saveAsts` in `carryOver.ts`), and `ownTexts`, the hashes of the
texts the module went through since the last transaction from the module doc's
`WebsocketProvider` (that update's text first; at most `OWN_TEXTS_LIMIT`). Once
the new stores have loaded the module (text `D_new`), `decideCarryOver`:

- `D_new == T_old` → `unchanged`: only the metadata is merged.
- `D_new` in `ownTexts` → `restore`: the file has nothing this client did not
  have, only its last edits are missing; `T_old` goes back as one undoable edit
  (`syncToCode`), with the metadata.
- anything else → `conflict`: the file is kept, and `FileChangedToast` offers
  "Restore my version" (the same edit).

The rest of the flow is in `reconnectProject`'s neighbours in
`$/providers/openedProjects`:

- A restored text gets its own undo step (`stopCapturingUndo` before and after
  the edit), and its toast (`RestoredToast`) offers Undo: the file may have been
  reverted on purpose while the host was down. Undo takes back only the restored
  change (`rebaseTextChange` from `T_old` to `D_new` onto the current text), and
  says so when later edits are in the same places.
- An open choice is a `PendingConflict` (the snapshot, and `base`, the text it
  was offered over). Restoring applies the change from `base` to `T_old` on top
  of the current text, so edits made while the toast was open survive; if they
  are in the same places, the toast asks again ("Replace with my version").
  Choices queue on `Project.conflicts`, one toast at a time. A session replaced
  while one is open carries it over and offers it again after the next load.
- An opening that ends without initialized stores drops what was carried over.

The design on #604 compared `D_new` with the last server text only; that took
edits that had reached the file before the last unsynced ones for a conflict,
hence the set. When the text is `T_old`, the same text parses to the same tree,
so `planCarryOver` also finds a saved AST by its printed place (span, type,
index) and gives it its old external id back, unless another AST has it: node
ids, and so the carried selection, survive the fresh ids a new session's parse
may give.
