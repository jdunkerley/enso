import { Err, type Result } from 'enso-common/src/utilities/data/result'

/** What the engine answers a one-shot evaluation on an expression in a function frame's body. */
export const NOT_IN_FRAME_MESSAGE =
  // Short: it is one line of a tree row (after "couldn't load: ") or of a banner.
  'Not available in a function frame'

/**
 * A one-shot evaluation (expanding a branch of a value, fetching the rows of a table from the
 * engine) is evaluated in the frame of the node's expression, and a body expression's frame is gone:
 * the engine refuses it. For a node in a frame's body this is the failure to answer with, at once,
 * so that nothing is sent and the panel does not wait; for any other node, \`undefined\`.
 */
export function unavailableInFrame(isBodyNode: boolean): Result<never> | undefined {
  return isBodyNode ? Err(NOT_IN_FRAME_MESSAGE) : undefined
}
