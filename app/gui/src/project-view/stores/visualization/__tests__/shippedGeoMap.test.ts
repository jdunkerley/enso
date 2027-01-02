/** @file The Geo Map that Standard.Visualization ships: its data shows with and without a background map. */
import { mountWithProviders } from '$/utils/testing/mountWithProviders'
import { pinnedDir } from '@/components/visualizations/__tests__/pinnedGoldens'
import { flushPromises } from '@vue/test-utils'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import GeoMapVisualization, {
  boundingBox,
  dataType,
  defaultPreprocessor,
  name,
  toGeoJSONs,
} from '../../../../../../../distribution/lib/Standard/Visualization/0.0.0-dev/visualizations/Geo_Map.vue'
import { FakeMap, fakeMapLibre, REMOTE_STYLE } from './fakeMapLibre'

vi.mock('@/util/visualizationBuiltins', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/util/visualizationBuiltins')>()),
  useVisualizationConfig: () => ({
    size: { x: 200, y: 200 },
    setToolbarOverlay: vi.fn(),
  }),
  loadMapLibre: () => Promise.resolve(fakeMapLibre),
}))

const fetchMock = vi.fn()
const answer = (status: number) => ({
  ok: status === 200,
  status,
  json: () => Promise.resolve(REMOTE_STYLE),
})
// eslint-disable-next-line camelcase
const DATA = { df_latitude: [1], df_longitude: [2] }
const DATA_LAYERS = ['vis-data-0-polygons', 'vis-data-0-lines', 'vis-data-0-points']

beforeEach(() => {
  fetchMock.mockResolvedValue(answer(200))
  vi.stubGlobal('fetch', fetchMock)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  fetchMock.mockReset()
  FakeMap.all = []
})

async function show(data: unknown = DATA) {
  const mounted = await mountWithProviders(GeoMapVisualization, { props: { data: data as never } })
  await flushPromises()
  return { ...mounted, map: () => FakeMap.all.at(-1)! }
}
const notice = (wrapper: Awaited<ReturnType<typeof show>>['wrapper']) =>
  wrapper.find('.notice').exists() ? wrapper.get('.notice').text() : null
const isPlain = (map: FakeMap) =>
  map.sources.has('countries') || map.style.sources.countries != null

describe('the map visualization', () => {
  test('shows the data at once on a plain background, then on the map of OpenFreeMap', async () => {
    let arrive!: (response: unknown) => void
    fetchMock.mockReturnValue(new Promise((resolve) => (arrive = resolve)))
    const { wrapper, map } = await show()
    expect(isPlain(map())).toBe(true)
    expect(map().layers).toEqual(DATA_LAYERS)
    expect(map().options.attributionControl).toEqual({ compact: false })
    arrive(answer(200))
    await flushPromises()
    expect(map().style).toBe(REMOTE_STYLE)
    expect(map().layers).toEqual(DATA_LAYERS)
    // The view was fitted with the first style: the user's own view is not changed again.
    expect(map().fitBounds).toHaveBeenCalledTimes(1)
    expect(notice(wrapper)).toBeNull()
  })

  test('asks for nothing but the style, which has none of the data', async () => {
    await show()
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      'https://tiles.openfreemap.org/styles/positron',
    ])
    expect(fetchMock.mock.calls[0]![1]).toEqual({ signal: expect.anything() })
  })

  test.each([
    ['there is no network', () => fetchMock.mockRejectedValue(new TypeError('Failed to fetch'))],
    ['the server fails', () => fetchMock.mockResolvedValue(answer(503))],
  ])('keeps the data on the plain background, and says so quietly, when %s', async (_, fail) => {
    fail()
    const { wrapper, map } = await show()
    expect(isPlain(map())).toBe(true)
    expect(map().layers).toEqual(DATA_LAYERS)
    expect(notice(wrapper)).toBe('Background map unavailable')
  })

  test('tries again when the network is back', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    const { map } = await show()
    window.dispatchEvent(new Event('online'))
    await flushPromises()
    expect(map().style).toBe(REMOTE_STYLE)
    expect(map().layers).toEqual(DATA_LAYERS)
  })

  test('goes back to the plain background when no tile can be had', async () => {
    const { wrapper, map } = await show()
    map().fire('error', { sourceId: 'openmaptiles', error: new Error('blocked') })
    await flushPromises()
    expect(isPlain(map())).toBe(true)
    expect(map().layers).toEqual(DATA_LAYERS)
    expect(notice(wrapper)).toBe('Background map unavailable')
  })

  test('keeps the map when a later tile fails, and drops the notice when tiles come again', async () => {
    const { wrapper, map } = await show()
    map().fire('data', { sourceId: 'openmaptiles', tile: {} })
    map().fire('error', { sourceId: 'openmaptiles', error: new Error('dropped') })
    await flushPromises()
    expect(map().style).toBe(REMOTE_STYLE)
    expect(notice(wrapper)).toBe('Background map unavailable')
    map().fire('data', { sourceId: 'openmaptiles', tile: {} })
    await flushPromises()
    expect(notice(wrapper)).toBeNull()
  })

  test('logs an error that is not of the background, and changes nothing', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { wrapper, map } = await show()
    map().fire('error', { sourceId: 'vis-data-0', error: new Error('bad geometry') })
    await flushPromises()
    expect(log).toHaveBeenCalled()
    expect(notice(wrapper)).toBeNull()
  })

  test('says so when the map cannot be drawn', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const draw = vi.spyOn(fakeMapLibre.maplibregl, 'Map').mockImplementation(() => {
      throw new Error('WebGL2 is required')
    })
    const { wrapper } = await show()
    expect(notice(wrapper)).toBe('The map cannot be drawn on this computer')
    draw.mockRestore()
  })

  test('replaces the data and fits to it when the value changes', async () => {
    const { setProps, map } = await show()
    await setProps({
      data: { layers: [DATA, DATA].map(() => ({ type: 'Scatterplot_Layer', data: [] })) },
    } as never)
    await flushPromises()
    expect(map().layers).toHaveLength(6)
    expect([...map().sources.keys()]).toEqual(['vis-data-0', 'vis-data-1'])
  })

  test.each([{}, [1, 2], 5, null])(
    'shows the empty map for data that is none (%j)',
    async (data) => {
      const { map } = await show(data)
      expect(map().layers).toEqual([])
      expect(map().fitBounds).not.toHaveBeenCalled()
    },
  )

  test('has a map of its own for each view, and removes it with the view', async () => {
    const first = await show()
    await show()
    expect(FakeMap.all).toHaveLength(2)
    first.unmount()
    expect(FakeMap.all[0]!.remove).toHaveBeenCalledTimes(1)
    expect(FakeMap.all[1]!.remove).not.toHaveBeenCalled()
  })
})

test('it is the Geo Map view of anything that converts to Viz_Table', () => {
  expect(name).toBe('Geo Map')
  expect(dataType).toBe('Standard.Visualization.Viz_Table.Viz_Table')
  expect(defaultPreprocessor).toEqual(['Standard.Visualization.Geo_Map', 'process_to_json_text'])
})

describe('the bounding box (in place of @turf/bbox)', () => {
  const golden = (file: string) => JSON.parse(readFileSync(path.join(pinnedDir, file), 'utf8'))

  test('of a table of places is the box around them', () => {
    expect(toGeoJSONs(golden('geo_mem_table.json')).map(boundingBox)).toEqual([
      [-0.1, 48.8, 2.3, 51.5],
    ])
  })

  test('of values that are not a map is nothing', () => {
    expect(toGeoJSONs(golden('geo_vector.json'))).toEqual([])
    expect(toGeoJSONs(golden('geo_mem_table_nothing_known.json'))).toEqual([])
    expect(toGeoJSONs(golden('geo_connection.json'))).toEqual([])
  })

  test('covers points, lines, polygons and collections, ignoring heights', () => {
    expect(
      boundingBox({
        type: 'GeometryCollection',
        geometries: [
          { type: 'Point', coordinates: [1, 2, 99] },
          {
            type: 'LineString',
            coordinates: [
              [-3, 4],
              [5, -6],
            ],
          },
          {
            type: 'Polygon',
            coordinates: [
              [
                [0, 0],
                [10, 0],
                [10, 7],
                [0, 0],
              ],
            ],
          },
        ],
      }),
    ).toEqual([-3, -6, 10, 7])
    expect(
      boundingBox({
        type: 'FeatureCollection',
        features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: [4, 5] } }],
      }),
    ).toEqual([4, 5, 4, 5])
  })

  test('of an empty layer is undefined, so the map is not fitted to it', () => {
    expect(boundingBox({ type: 'FeatureCollection', features: [] })).toBeUndefined()
    expect(boundingBox({ type: 'Feature', geometry: null })).toBeUndefined()
  })
})
