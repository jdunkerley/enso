import type { NodeMetadataFields, VisualizationSettings } from 'ydoc-shared/ast'

/**
 * Node data that is copied to the clipboard. Used for serializing and deserializing the node
 * information. Kept apart from `graphClipboard.ts` (which reaches the graph and the toasts) so that
 * the help panel's examples, and through them the docs site generator, can name the type.
 */
export interface CopiedNode {
  expression: string
  binding?: string
  documentation?: string | undefined
  metadata?: NodeMetadataFields
<<<<<<< origin/develop
  visualizationSettings?: VisualizationSettings | undefined
=======
  /** The import lines its code needs: pasting adds those that the project lacks. */
  imports?: string[]
>>>>>>> 26c63d4b002e7ff96c6743f208fb5c514d0fc157
}
