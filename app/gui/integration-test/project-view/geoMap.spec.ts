/**
 * @file The Geo Map in the app: the view that Standard.Visualization ships, compiled at run time, with
 * the MapLibre and web worker that come with the IDE. The tile server is faked: no test reaches it.
 */
import type DrivePageActions from 'integration-test/actions/DrivePageActions'
import { expect, test, type Locator, type Page } from 'integration-test/base'
import {
  setMockLibraryVisualizations,
  setMockNodeStates,
  updateVisualizationData,
} from 'integration-test/mock/lsHandler'
import { readFileSync } from 'node:fs'
import * as locate from './locate'

const VIEW = readFileSync(
  new URL(
    '../../../../distribution/lib/Standard/Visualization/0.0.0-dev/visualizations/Geo_Map.vue',
    import.meta.url,
  ),
  'utf8',
)
const TILES = 'https://tiles.openfreemap.org/'
const ATTRIBUTION = 'OpenFreeMap © OpenMapTiles Data from OpenStreetMap'
/** A style with one raster source, whose tiles are a plain green: as little as a map can have. */
const STYLE = {
  version: 8,
  sources: {
    openmaptiles: {
      type: 'raster',
      tiles: [`${TILES}t/{z}/{x}/{y}.png`],
      tileSize: 256,
      attribution: ATTRIBUTION,
    },
  },
  layers: [{ id: 'tiles', type: 'raster', source: 'openmaptiles' }],
}
const GREEN_TILE = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgWMUAAAFYAKtetXYTAAAAAElFTkSuQmCC',
  'base64',
)
/** A red point, line and polygon. */
const DATA = {
  layers: [
    {
      type: 'Scatterplot_Layer',
      data: [{ latitude: 51.5, longitude: -0.12, color: '#ff0000', radius: 12, label: 'London' }],
    },
    {
      type: 'GeoJsonLayer',
      data: {
        type: 'FeatureCollection',
        features: [
          {
            type: 'Feature',
            properties: { color: '#ff0000' },
            geometry: {
              type: 'LineString',
              coordinates: [
                [-0.12, 51.5],
                [2.35, 48.85],
              ],
            },
          },
          {
            type: 'Feature',
            properties: { color: '#ff0000' },
            geometry: {
              type: 'Polygon',
              coordinates: [
                [
                  [-4, 52],
                  [-3, 53],
                  [-2, 52],
                  [-4, 52],
                ],
              ],
            },
          },
        ],
      },
    },
  ],
}

test.use({
  // MapLibre draws with WebGL 2, which a headless Chromium has only in software, and only if allowed.
  // Do not add `--use-angle=swiftshader`: it draws the whole page that way, and one screenshot then
  // took longer than an assertion waits on CI. A small window is for the same reason.
  launchOptions: { args: ['--enable-unsafe-swiftshader'] },
  viewport: { width: 1280, height: 800 },
  setupApi: {
    local: () => {
      setMockLibraryVisualizations({
        namespace: 'Standard',
        name: 'Visualization',
        files: { 'Geo_Map.vue': VIEW },
      })
      setMockNodeStates([
        {
          // The topmost node: the map under it is wholly in the window.
          binding: 'five',
          visualization: {
            identifier: {
              module: { kind: 'Library', name: 'Standard.Visualization' },
              name: 'Geo Map',
            },
            visible: true,
            width: 520,
            height: 360,
          },
        },
      ])
      updateVisualizationData('Standard.Visualization.Geo_Map.process_to_json_text', DATA)
    },
  },
})

/** How many pixels of the map are nearly pure red (the data) and nearly pure green (the tiles). */
async function colors(page: Page, map: Locator) {
  const image = (await map.screenshot()).toString('base64')
  return page.evaluate(async (image) => {
    const bitmap = new Image()
    bitmap.src = `data:image/png;base64,${image}`
    await bitmap.decode()
    const canvas = document.createElement('canvas')
    ;[canvas.width, canvas.height] = [bitmap.width, bitmap.height]
    const context = canvas.getContext('2d')!
    context.drawImage(bitmap, 0, 0)
    const { data } = context.getImageData(0, 0, canvas.width, canvas.height)
    let [red, green] = [0, 0]
    for (let i = 0; i < data.length; i += 4) {
      const [r, g, b] = [data[i]!, data[i + 1]!, data[i + 2]!]
      if (r > 220 && g < 60 && b < 60) red++
      if (g > 130 && r < 60 && b < 60) green++
    }
    return { red, green }
  }, image)
}

const mapOf = (page: Page) => locate.anyVisualization(page).locator('.GeoMapVisualization')

/** Open the project, once the routes are in place: the map asks for its background at once. */
async function openMap(drivePage: DrivePageActions, page: Page) {
  // As the `editorPage` fixture does: the documentation panel would cover the map.
  await drivePage.driveTable
    .openProject('Mock Project')
    .expectProjectEditorOpened('Mock Project')
    .expectDocsPanel()
    .toggleDocsAssetPanel()
  // The colours are counted on the screen.
  await expect(mapOf(page)).toBeInViewport({ ratio: 1 })
}

test('shows the data over the background, with its attribution', async ({ drivePage, page }) => {
  const requested: string[] = []
  await page.route(`${TILES}**`, (route) => {
    const url = route.request().url()
    requested.push(url)
    const headers = { 'access-control-allow-origin': '*' }
    return url.endsWith('/styles/positron') ?
        route.fulfill({ json: STYLE, headers })
      : route.fulfill({ body: GREEN_TILE, contentType: 'image/png', headers })
  })
  await openMap(drivePage, page)
  const map = mapOf(page)
  await expect.poll(async () => (await colors(page, map)).green).toBeGreaterThan(5000)
  await expect.poll(async () => (await colors(page, map)).red).toBeGreaterThan(100)
  await expect(map.locator('.maplibregl-ctrl-attrib')).toContainText(ATTRIBUTION)
  await expect(locate.anyVisualization(page).getByText('Background map unavailable')).toHaveCount(0)
  // Nothing but the style and the tiles of what is looked at.
  for (const url of requested) {
    expect(url).toMatch(/\/styles\/positron$|\/t\/\d+\/\d+\/\d+\.png$/)
  }
})

test('shows the data on a plain background when the tiles cannot be had', async ({
  drivePage,
  page,
}) => {
  // (`registerMocks` already refuses every request to the server.)
  await openMap(drivePage, page)
  const map = mapOf(page)
  await expect(locate.anyVisualization(page).getByText('Background map unavailable')).toBeVisible()
  await expect.poll(async () => (await colors(page, map)).red).toBeGreaterThan(100)
  expect((await colors(page, map)).green).toBe(0)
})

test('goes back to the plain background when the style comes and no tile does', async ({
  drivePage,
  page,
}) => {
  await page.route(`${TILES}**`, (route) =>
    route.request().url().endsWith('/styles/positron') ?
      route.fulfill({ json: STYLE, headers: { 'access-control-allow-origin': '*' } })
    : route.abort(),
  )
  await openMap(drivePage, page)
  const map = mapOf(page)
  await expect(locate.anyVisualization(page).getByText('Background map unavailable')).toBeVisible()
  await expect.poll(async () => (await colors(page, map)).red).toBeGreaterThan(100)
})
