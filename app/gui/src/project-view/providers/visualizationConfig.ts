import type { ToValue } from '$/utils/reactivity'
import type { NodeCreationOptions } from '@/components/GraphEditor/nodeCreation'
import type { ToolbarItem } from '@/components/visualizations/toolbar'
import { createContextStore } from '@/providers'
import { Ast } from '@/util/ast'
import type { Vec2 } from '@/util/data/vec2'
import { ProjectPath } from '@/util/projectPath'
import { reactive } from 'vue'

export interface VisualizationConfig {
  /** The Enso type of the data being visualized. */
  readonly nodeType: ProjectPath | undefined
  /** The size of the area available for the visualization to draw its content. */
  readonly size: Vec2
  /**
   * The arguments of the preprocessor (see `setPreprocessor`) the data was asked for with. A
   * visualization that lets the user choose them starts from these: it is mounted again when it is
   * hidden and shown, and when its node fails and recovers.
   */
  readonly preprocessorArguments: readonly string[]
  /**
   * A choice the user made in this visualization of this node, as `setSetting` saved it: reactive,
   * and `undefined` when there is none. The value comes from the project file, which anything may
   * have written: check its type.
   */
  readonly getSetting: (name: string) => unknown
  /**
   * Save a choice with the project (a JSON value; `undefined` removes it): one undo step. Save only
   * what the user chose, never a default, and keep it when the data cannot follow it for now.
   */
  readonly setSetting: (name: string, value: unknown) => void
  /** Create graph nodes. */
  createNodes: (...options: NodeCreationOptions[]) => void
  /** Set the preprocessor that prepares the visualization data on the backend. */
  setPreprocessor: (
    visualizationModule: string,
    expression: string,
    ...positionalArgumentsExpressions: string[]
  ) => void
  /** Provide a toolbar definition. */
  setToolbar: (toolbar: ToValue<Readonly<ToolbarItem[]>>) => void
  /**
   * If set to `true`, the toolbar will be overlayed on top of the visualization, instead of in a space reserved above
   * it. By default, this is `false`.
   */
  setToolbarOverlay: (enableOverlay: boolean) => void
  /**
   * Whether `executeExpression` can answer: not for a preview, a node without a name or one in a
   * function frame's body, where a visualization has only the data it was given.
   */
  readonly canExecuteExpression: boolean
  /**
   * Evaluate an expression on the visualized node. It gives up after `timeoutMs` (5 s when
   * omitted); `null` waits for the engine's answer however long it takes.
   */
  executeExpression: (
    expressionFunction: (nodeIdentifier: string) => Ast.Owned<Ast.Expression>,
    timeoutMs?: number | null,
  ) => any
}

export { provideVisualizationConfig }
const [provideVisualizationConfig, injectVisualizationConfig] = createContextStore(
  'Visualization config',
  reactive<VisualizationConfig>,
)

// The visualization config public API should not expose the `allowMissing` parameter. It should
// look like an ordinary vue composable.

/** TODO: Add docs */
export function useVisualizationConfig() {
  return injectVisualizationConfig()
}
