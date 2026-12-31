# project-view/components/ComponentBrowser/

The component browser's list: what is shown and in which order.

- `filtering.ts` — `Filtering.filter` decides whether an entry matches and its
  score: methods only, not `private`, never from `Standard.Visualization` (an
  IDE-only library, hidden even when a self type is known), not in a standard
  library's `Internal` module unless a self type is known, the self type, and
  the search pattern (words, initials, aliases, owner). Lower scores are better.
- `component.ts` — `makeComponentLists` builds the groups' lists, ordered by
  `compareSuggestions`: score; then, while searching, entries of the libraries
  the module imports and of the project itself (`importedLibraries` in
  `module/imports.ts`); then group, kind, module and id. The main view (no
  search text) is not reordered by imports. A macro another library contributed
  (`macro_for`) is found through `SuggestionDb.macrosOf`; the component carries
  `macroContributor`, and accepting it adds that entry's import (`macroImports`
  in `input.ts`, kept while the code holds the macro, since `..Workbook` names
  no type).
- `ComponentList.vue` — renders the lists; it reads the module's imports from
  the module store.
- `input.ts` — the browser's input and what accepting an entry inserts,
  including `requiredImports`.

**Every one-shot evaluation makes the engine run the program** (#999): the
preview of typed code, and a question about a type's default widget. The preview
(`previewDataSource` in `ComponentBrowser.vue`) therefore evaluates a code once,
200 ms after the last key, and again only when the method's code changes. While
an edited node's code is unchanged it shows the node's own value, also while
that is computed again. What the preview depends on must be values that compare
equal (strings, ids), never an object made anew for every key, and an evaluation
must not read what writing its own slot changes (`VisualizationDataRegistry`).
`componentBrowser.spec.ts` counts the evaluations (`mockSlotLog`).
