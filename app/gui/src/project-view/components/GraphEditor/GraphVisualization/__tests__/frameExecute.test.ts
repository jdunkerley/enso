import {
  NOT_IN_FRAME_MESSAGE,
  unavailableInFrame,
} from '@/components/GraphEditor/GraphVisualization/frameExecute'
import { expect, test } from 'vitest'

test("a one-shot evaluation on a body node fails at once with the engine's reason; on any other node it goes on", () => {
  const refused = unavailableInFrame(true)
  expect(refused?.ok).toBe(false)
  if (refused && !refused.ok) expect(refused.error.message()).toContain(NOT_IN_FRAME_MESSAGE)
  expect(unavailableInFrame(false)).toBeUndefined()
})
