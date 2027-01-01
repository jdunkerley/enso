/**
 * @file The feature flags as the module loads them: an older saved version is migrated (and saved
 * migrated), and `window.overrideFeatureFlags` overrides the saved flags. A file of its own, because
 * the module defines non-configurable globals and so can be loaded only once per test file.
 */
import { expect, test, vi } from 'vitest'

test('The saved flags are migrated, and overridden by `window.overrideFeatureFlags`', async () => {
  localStorage.setItem(
    'enso-feature-flags',
    JSON.stringify({
      state: {
        featureFlags: { enableLocalBackend: false, enableMultitabs: true, monoNodes: false },
      },
      version: 3,
    }),
  )
  // Read-only to the application; the integration tests' mocks set it too.
  vi.stubGlobal('overrideFeatureFlags', {
    enableLocalBackend: true,
  } satisfies Window['overrideFeatureFlags'])

  const { getFeatureFlag } = await import('../featureFlags')

  expect(getFeatureFlag('enableMultitabs')).toBe(true)
  expect(getFeatureFlag('enableLocalBackend')).toBe(true)
  const saved = JSON.parse(localStorage.getItem('enso-feature-flags') ?? 'null')
  expect(saved.version).toBe(5)
  expect(saved.state.featureFlags).toMatchObject({ enableMultitabs: true })
  expect(saved.state.featureFlags).not.toHaveProperty('monoNodes')
})
