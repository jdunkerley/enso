/**
 * @file MapLibre GL JS for the map visualization (`loadMapLibre` of `builtins`): bundled with the IDE,
 * so that it loads with no network, and imported only when a map is first shown.
 */
import * as maplibregl from 'maplibre-gl'
import css from 'maplibre-gl/dist/maplibre-gl.css?inline'
// The library finds no worker by itself once bundled. It is a module of its own, served beside the app.
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url'
import { feature } from 'topojson-client'
import type { GeometryCollection, Topology } from 'topojson-specification'
import { defineComponent } from 'vue'
import world from 'world-atlas/countries-110m.json'

maplibregl.setWorkerUrl(new URL(workerUrl, location.href).href)

export { maplibregl }

/** MapLibre's CSS: Vue copies a component's styles into the shadow root it is mounted in. */
export const MapLibreStyles = defineComponent({
  name: 'MapLibreStyles',
  styles: [css],
  render: () => null,
})

/**
 * A ring that crosses the antimeridian and comes back (Russia, Fiji) is drawn on past 180° rather
 * than back across the whole map. One that goes right round the world (Antarctica) is left alone.
 */
function unwrap(ring: number[][]) {
  let turns = 0
  const longitudes = ring.map(([longitude], i) => {
    const step = i > 0 ? longitude! - ring[i - 1]![0]! : 0
    turns +=
      step > 180 ? -360
      : step < -180 ? 360
      : 0
    return longitude! + turns
  })
  if (turns === 0) for (const [i, point] of ring.entries()) point[0] = longitudes[i]!
}

const countries = feature(
  world as unknown as Topology,
  world.objects.countries as GeometryCollection,
)
for (const { geometry } of countries.features) {
  if (geometry.type === 'Polygon') geometry.coordinates.forEach(unwrap)
  else if (geometry.type === 'MultiPolygon') geometry.coordinates.flat().forEach(unwrap)
}

/**
 * The countries of the world, from Natural Earth at 1:110m (public domain): the background of a map
 * with no tiles.
 */
export const countryShapes: object = countries
