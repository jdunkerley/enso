/** @file Telling an evaluation that a Stop ended from one that failed. */
import type { Result } from 'enso-common/src/utilities/data/result'
import { EXECUTION_STOPPED_MESSAGE } from 'ydoc-shared/languageServerTypes'

/** Whether the payload of a failure says that the user's Stop ended the evaluation. */
export function isStopMessage(payload: unknown): boolean {
  return String(payload).includes(EXECUTION_STOPPED_MESSAGE)
}

/** Whether the evaluation gave no answer because the user pressed Stop: it is no failure. */
export function endedByStop(result: Result<unknown>): boolean {
  return !result.ok && isStopMessage(result.error.payload)
}
