/** @file Telling an evaluation that a Stop ended from one that failed. */
import type { Result } from 'enso-common/src/utilities/data/result'
import { EXECUTION_STOPPED_MESSAGE } from 'ydoc-shared/languageServerTypes'

/** Whether the evaluation gave no answer because the user pressed Stop: it is no failure. */
export function endedByStop(result: Result<unknown>): boolean {
  return !result.ok && String(result.error.payload).includes(EXECUTION_STOPPED_MESSAGE)
}
