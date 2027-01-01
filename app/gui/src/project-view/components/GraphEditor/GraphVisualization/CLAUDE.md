# GraphVisualization

The parts of a node's visualization panel (`../GraphVisualization.vue`): its
data (`visualizationData.ts`), size (`visualizationSize.ts`), toolbar and the
menu of the tools that do not fit it (`VisualizationToolbar.vue`,
`ToolbarOverflowMenu.vue`, `toolbarFit.ts`), and the settings
(`visualizationSettings.ts`).

## A visualization's own settings

What a visualization lets the user choose, and should still have when the
project is opened again, goes through the visualization config:

```ts
const config = useVisualizationConfig();
const column = computed(() => {
  const saved = config.getSetting("xColumn");
  return typeof saved === "string" ? saved : undefined;
});
config.setSetting("xColumn", "spend"); // `undefined` removes it
```

- **Read it reactively, and derive from it.** Undo, another person and a
  reconnect change it under a mounted visualization, so do not copy it into a
  `ref` at setup. State that belongs to one value of it (a zoom into the chosen
  column, say) must be dropped when it changes.
- **Save only what the user chose**, never a default, and keep it when the data
  cannot follow it: a column that is gone may come back.
- **Check the type.** The value comes from the project file.
- A library's visualization has the same two functions. One that must also run
  in an older IDE calls them as `config.setSetting?.(…)`.
- A visualization of something that is no node (a component not yet made) keeps
  its settings only as long as its panel.

**Where they are.** One widget-metadata entry per setting on the node's root
expression, `visualization:<module>/<name>:<setting>`
(`ydoc-shared/src/ast/visualizationSettings.ts`). Widget metadata is written to
the file and read back by every version of the IDE, also one that knows nothing
of the key, which a field of the node's metadata would not be. Each is a step of
the undo stack, as choosing the visualization or resizing it is. It is not part
of `NodeMetadataFields`, so whatever moves a node's state to another expression
moves the settings too: the text sync (`syncToCode.ts`), copy and paste, and the
carry-over of a replaced session. Graph edits that replace a root expression
copy all its metadata already.
