/** @file The map library as the IDE gives it: where its worker is, and the countries for no tiles. */
import { expect, test, vi } from 'vitest'

const setWorkerUrl = vi.hoisted(() => vi.fn())
vi.mock('maplibre-gl', () => ({ setWorkerUrl }))

test('MapLibre is told where its worker is, and comes with the countries of the world', async () => {
  const { countryShapes } = await import('@/util/mapLibre')
  expect(setWorkerUrl).toHaveBeenCalledWith(expect.stringContaining('maplibre-gl-worker'))
  const { features } = countryShapes as {
    features: {
      properties: { name: string }
      geometry: { type: string; coordinates: number[][][] | number[][][][] }
    }[]
  }
  expect(features.length).toBeGreaterThan(150)
  // Only Antarctica, which goes round the world, steps across the whole map.
  const across = features.filter(({ geometry }) => {
    const rings = geometry.coordinates.flat(geometry.type === 'Polygon' ? 0 : 1) as number[][][]
    return rings.some((ring) =>
      ring.some((point, i) => i > 0 && Math.abs(point[0]! - ring[i - 1]![0]!) > 180),
    )
  })
  expect(across.map(({ properties }) => properties.name)).toEqual(['Antarctica'])
})
