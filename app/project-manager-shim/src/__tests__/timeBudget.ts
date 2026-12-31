/**
 * @file The time budget of a test file that writes real files or starts real processes. On a loaded
 * machine such work passes vitest's default of 5 s a test, though it takes well under a second on an
 * idle one (#1036), so these files call {@link allowForRealIo} before declaring their tests. Files
 * of pure logic keep the default.
 */
import { vi } from 'vitest'

/** Give this file's tests and hooks 30 s each. A passing test takes no longer for it. */
export function allowForRealIo(): void {
  vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })
}
