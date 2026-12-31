import type { FeatureFlags } from '$/providers/featureFlags'
import type { JvmAotTrainingStatus } from 'enso-common/src/jvmAot'
import { UUID } from 'enso-common/src/services/Backend'
import { toRfc3339 } from 'enso-common/src/utilities/data/dateTime'
import { test as base, expect as baseExpect, type Locator, type Page } from 'playwright/test'
import DrivePageActions from './actions/DrivePageActions'
import type EditorPageActions from './actions/EditorPageActions'
import { mockLocalApi, type MockLocalApi } from './mock/localApi'
import { resetMockState } from './mock/lsHandler'
import { recordCloudRequests, registerMocks } from './mock/registerMocks'

export type * from 'playwright/test'

/** Wait for the app to load: no loading screen, and the drive (or a project) on screen. */
export async function waitForAppLoaded(page: Page) {
  await page.waitForLoadState()
  await baseExpect(page.getByTestId('loading-screen')).toHaveCount(0, { timeout: 30_000 })
  await baseExpect(
    page.getByTestId('drive-view').or(page.locator('.ProjectView')).first(),
  ).toBeVisible({ timeout: 30_000 })
}

export const test = base.extend<{
  featureFlags: Partial<FeatureFlags>
  /** The JDK AOT cache training's status when the page loads (`registerMocks`); `idle` by default. */
  jvmAotTrainingStatus: JvmAotTrainingStatus
  /** Whether the page has `window.api.secrets`, as the desktop app does (`registerMocks`). */
  secretsApi: boolean
  setupApi: {
    local?: (api: MockLocalApi) => void
    addDefaultProject?: boolean
  }
  /**
   * Every request the page made to Enso Cloud (`CLOUD_URL`), as `METHOD url`. An automatic fixture:
   * each is aborted unless a later route answers it, and a test that leaves one recorded fails.
   */
  cloudRequests: string[]
  /**
   * The mock's module state, reset before each test. Automatic, so that it is set up before
   * `beforeEach` hooks and the other fixtures, whose own overrides then stay.
   */
  mockState: void
  localApi: MockLocalApi
  drivePage: DrivePageActions
  editorPage: EditorPageActions
}>({
  featureFlags: [{}, { option: true }],
  jvmAotTrainingStatus: ['idle', { option: true }],
  secretsApi: [false, { option: true }],
  setupApi: [{}, { option: true }],
  cloudRequests: [
    async ({ page }, use) => {
      const requests = await recordCloudRequests(page)
      await use(requests)
      baseExpect(requests, 'requests to Enso Cloud').toEqual([])
    },
    { auto: true },
  ],
  mockState: [
    // Playwright reads a fixture's dependencies from this pattern: it has none.
    // eslint-disable-next-line no-empty-pattern
    async ({}, use) => {
      resetMockState()
      await use()
    },
    { auto: true },
  ],
  localApi: async ({ page, setupApi }, use) => {
    const api = await mockLocalApi(page)
    if (setupApi?.addDefaultProject ?? true) {
      api.addProject({
        metadata: {
          id: UUID('135af445-bcfb-42fe-aa74-96f95e99c28b'),
          name: 'Mock Project',
          namespace: 'local',
          created: toRfc3339(new Date()),
        },
      })
    }

    setupApi.local?.(api)
    return use(api)
  },
  drivePage: async ({ page, localApi, featureFlags, jvmAotTrainingStatus, secretsApi }, use) => {
    // Only make sure that the local API mock is registered; the spec uses it through `localApi`.
    const _ = { localApi }
    await registerMocks(page, featureFlags, { jvmAotTrainingStatus, secretsApi })
    await page.goto('/')
    await waitForAppLoaded(page)
    await use(new DrivePageActions(page, {}))
  },

  editorPage: async ({ drivePage }, use) => {
    const editorPage = drivePage.driveTable
      .openProject('Mock Project')
      .expectProjectEditorOpened('Mock Project')
      .expectNodePositionsInitialized()
      .expectDocsPanel()
      .toggleDocsAssetPanel()
    await use(await editorPage)
    return
  },
})

export const expect = baseExpect.extend({
  /**
   * Ensures that at least one of the elements that the Locator points to,
   * is an attached and visible DOM node.
   */
  async toExist(locator: Locator) {
    // Counter-intuitive, but correct:
    // https://playwright.dev/docs/api/class-locatorassertions#locator-assertions-to-be-visible
    const assertionName = 'toExist'
    let pass: boolean
    try {
      await expect(locator.first()).toBeVisible()
      pass = true
    } catch {
      pass = false
    }

    const message = () =>
      this.utils.matcherHint(assertionName, locator, '', {
        isNot: this.isNot,
      })

    return {
      message,
      pass,
      name: assertionName,
    }
  },

  async toHaveCountGreaterThan(locator: Locator, n: number) {
    const assertionName = 'toHaveCountGreaterThan'
    let pass: boolean
    try {
      await expect(locator.nth(n)).toBeVisible()
      pass = true
    } catch {
      pass = false
    }

    const message = () =>
      this.utils.matcherHint(assertionName, locator, '', {
        isNot: this.isNot,
      })

    return {
      message,
      pass,
      name: assertionName,
    }
  },

  /**
   * Ensures that the graph node the Locator points to is selected (or, negated, is not). Retries
   * like the built-in assertions: a custom matcher is not retried by Playwright, so it has to
   * delegate to one that is, in the requested direction. Checking once (as this used to, with a
   * 50 ms timeout) made the result depend on whether the app had caught up by then.
   */
  async toBeSelected(locator: Locator, options?: { timeout?: number }) {
    const assertionName = 'toBeSelected'
    const selectedClass = /(?<=^| )selected(?=$| )/
    let pass: boolean
    try {
      const expectation = this.isNot ? baseExpect(locator).not : baseExpect(locator)
      await expectation.toHaveClass(selectedClass, { timeout: options?.timeout ?? this.timeout })
      pass = !this.isNot
    } catch {
      // Do not log the error.
      pass = this.isNot
    }

    const message = () =>
      this.utils.matcherHint(assertionName, locator, '', {
        isNot: this.isNot,
      })

    return {
      message,
      pass,
      name: assertionName,
    }
  },
})
