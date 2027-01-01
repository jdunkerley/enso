/**
 * @file What the user chose inside a visualization of a node (the scatter plot's x column, say).
 *
 * Each setting is one entry of the widget metadata of the node's root expression, under
 * `visualization:<visualization>:<name>`: widget metadata is written to the project file and read
 * back by every version of the IDE, also one that knows nothing of the key, and changes of two
 * settings by two people merge. It is not among {@link NodeMetadataFields}, so whatever moves a
 * node's state to another expression has to move these too.
 */
import type { VisualizationIdentifier } from '../yjsModel'
import type { Ast, MutableAst } from './tree'

const PREFIX = 'visualization:'

/** Settings by their keys in the widget metadata. */
export type VisualizationSettings = Readonly<Record<string, unknown>>

/** The widget metadata key of the setting `name` of a visualization. */
export function visualizationSettingKey(
  { module, name: visualization }: VisualizationIdentifier,
  name: string,
): string {
  const from = module.kind === 'Library' ? `Library/${module.name}` : module.kind
  return `${PREFIX}${from}/${visualization}:${name}`
}

/** The settings among the entries of a node's widget metadata, of all its visualizations. */
export function visualizationSettingsIn(
  widgets: Iterable<readonly [string, unknown]>,
): VisualizationSettings {
  return Object.fromEntries([...widgets].filter(([key]) => key.startsWith(PREFIX)))
}

/** The settings of the node whose root expression `ast` is. */
export function visualizationSettingsOf(ast: Pick<Ast, 'widgetsMetadata'>): VisualizationSettings {
  return visualizationSettingsIn(ast.widgetsMetadata() as ReadonlyMap<string, unknown>)
}

/** Make `ast` hold exactly `settings`, leaving its other widget metadata as it is. */
export function setVisualizationSettings(ast: MutableAst, settings: VisualizationSettings) {
  const widgets = ast.mutableWidgetsMetadata()
  for (const key of Object.keys(visualizationSettingsOf(ast)))
    if (!Object.hasOwn(settings, key)) widgets.delete(key)
  for (const [key, value] of Object.entries(settings))
    if (key.startsWith(PREFIX) && JSON.stringify(widgets.get(key)) !== JSON.stringify(value))
      widgets.set(key, value)
}
