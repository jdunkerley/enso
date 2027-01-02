<script lang="ts">
export const name = 'Geo Map'
export const icon = 'compass'
export const dataType = 'Standard.Visualization.Viz_Table.Viz_Table'
export const defaultPreprocessor = [
  'Standard.Visualization.Geo_Map',
  'process_to_json_text',
] as const
const DEFAULT_COLOR = 'rgb(78, 165, 253)'
const DEFAULT_RADIUS = 8
/** With no data to fit to, the world. */
const DEFAULT_MAP_ZOOM = 1
const DEFAULT_MAX_MAP_ZOOM = 18
const FIT_PADDING = 10
const DATA_ID_PREFIX = 'vis-data-'
/**
 * OpenFreeMap (https://openfreemap.org/tos): free, with no key and no limit. Its styles name their
 * tiles, fonts and icons on the same host, and the attribution that must stay visible. One light
 * style serves the dark theme too, which inverts the whole window: a dark one would come out light.
 */
const BASEMAP_STYLE = 'https://tiles.openfreemap.org/styles/positron'
const BASEMAP_TIMEOUT_MS = 8000
/** The colours of the plain background, near those of the style. */
const PLAIN_COLORS = { sea: '#d4dadc', land: '#f2f3f0', border: '#d3d6d2' }

// A library visualization is compiled at run time and not type-checked: it cannot use
// `@types/geojson` or MapLibre's types. These local types document what this file reads.

/** A GeoJSON object (RFC 7946): a geometry, a Feature, or a collection of either. */
export interface GeoJSON {
  type: string
  [key: string]: unknown
}

interface ScatterplotLayer {
  type: 'Scatterplot_Layer'
  data: Location[]
}

interface GeoJsonLayer {
  type: 'GeoJsonLayer'
  data: GeoJSON | GeoJSON[]
}

type Layer = ScatterplotLayer | GeoJsonLayer

type Color = string

interface Location {
  latitude: number
  longitude: number
  color?: Color | undefined
  radius?: number | undefined
  label?: string | undefined
}

interface DataFrame {
  df_latitude: number[]
  df_longitude: number[]
  df_color?: Color[]
  df_radius?: number[]
  df_label?: string[]
}

/** The GeoJSON layers a visualization value describes; a value that is not a map gives none. */
export function toGeoJSONs(data: unknown): GeoJSON[] {
  // Values that are not a map (a number, a vector, `{}` for a column) show the empty map.
  if (data == null || typeof data !== 'object') return []
  if ('type' in data) return [layerToGeoJSON(data as Layer)]
  if ('df_latitude' in data) return [dataframeToGeoJSON(data as DataFrame)]
  if ('layers' in data && Array.isArray(data.layers)) {
    return (data.layers as Layer[]).map(layerToGeoJSON)
  }
  return []
}

function layerToGeoJSON(layer: Layer): GeoJSON {
  switch (layer.type) {
    case 'Scatterplot_Layer':
      return {
        type: 'FeatureCollection',
        features: layer.data.map((location) => ({
          type: 'Feature',
          geometry: {
            type: 'Point',
            coordinates: [location.longitude, location.latitude],
          },
          properties: {
            color: location.color,
            radius: location.radius,
            label: location.label,
          },
        })),
      }
    case 'GeoJsonLayer':
      if (layer.data instanceof Array) {
        return {
          type: 'GeometryCollection',
          geometries: layer.data,
        }
      } else {
        return layer.data
      }
  }
}

function dataframeToGeoJSON(df: DataFrame): GeoJSON {
  const features: GeoJSON[] = []
  for (let i = 0; i < df.df_latitude.length; i += 1) {
    const latitude = df.df_latitude[i]!
    const longitude = df.df_longitude[i]!
    const label = df.df_label?.[i]
    const color = df.df_color?.[i]
    const radius = df.df_radius?.[i]
    features.push({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [longitude, latitude] },
      properties: { label, color, radius },
    })
  }
  return { type: 'FeatureCollection', features }
}

/**
 * `[west, south, east, north]` around every position in a GeoJSON value (heights ignored), or
 * `undefined` when it has none. In place of `@turf/bbox`, which a library visualization cannot
 * import.
 */
export function boundingBox(value: unknown): [number, number, number, number] | undefined {
  let box: [number, number, number, number] | undefined
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) {
      if (typeof node[0] === 'number' && typeof node[1] === 'number') {
        const x = node[0]
        const y = node[1]
        box =
          box ?
            [Math.min(box[0], x), Math.min(box[1], y), Math.max(box[2], x), Math.max(box[3], y)]
          : [x, y, x, y]
      } else {
        node.forEach(visit)
      }
    } else if (node != null && typeof node === 'object') {
      const object = node as Record<string, unknown>
      visit(object.coordinates)
      visit(object.geometry)
      visit(object.geometries)
      visit(object.features)
    }
  }
  visit(value)
  return box
}
</script>

<script setup lang="ts">
import { loadMapLibre, useVisualizationConfig } from 'builtins'
import {
  computed,
  effectScope,
  onScopeDispose,
  ref,
  shallowRef,
  useTemplateRef,
  watch,
  type EffectScope,
} from 'vue'

// A value that is not a map (a number, `null`) is shown too, as the empty map, and a typed prop
// would warn about it.
const props = defineProps<{ data: unknown }>()
const config = useVisualizationConfig()

/** MapLibre GL, which comes with the IDE, once it is loaded. */
const mapLibre = shallowRef<any>()
const failure = ref<string>()
loadMapLibre().then(
  (module: unknown) => (mapLibre.value = module),
  (error: unknown) => {
    failure.value = 'The map could not be loaded'
    console.error(error)
  },
)
const mapNode = useTemplateRef('mapNode')

const dataAsGeoJSONs = computed(() => toGeoJSONs(props.data))

/** The background map could not be had: the data is on a plain one, or on what had arrived. */
const basemapMissing = ref(false)

/** The countries only: what the data is shown on until the background map arrives, and without it. */
function plainStyle(countries: unknown) {
  return {
    version: 8,
    sources: { countries: { type: 'geojson', data: countries } },
    layers: [
      { id: 'sea', type: 'background', paint: { 'background-color': PLAIN_COLORS.sea } },
      { id: 'land', type: 'fill', source: 'countries', paint: { 'fill-color': PLAIN_COLORS.land } },
      {
        id: 'borders',
        type: 'line',
        source: 'countries',
        paint: { 'line-color': PLAIN_COLORS.border },
      },
    ],
  }
}

/**
 * A MapLibre map in `container` that keeps {@link dataAsGeoJSONs} on it, and is removed with the
 * current scope.
 */
function createMap(container: HTMLElement, { maplibregl, countryShapes }: any) {
  const plain = () => plainStyle(countryShapes)
  const map = new maplibregl.Map({
    container,
    style: plain(),
    zoom: DEFAULT_MAP_ZOOM,
    // Written out, also on a small map: the background's terms ask for it.
    attributionControl: { compact: false },
  })
  const disposed = new AbortController()
  /** Whether the style is there to add the data to. */
  let styleLoaded = false
  /** Whether the view has been fitted to the data there is now. */
  let fitted = false
  /** The sources of the background map, while it is the style. */
  let basemapSources = new Set<string>()
  let basemapShown = false
  /** What of the data is on the map. */
  const added = { sources: [] as string[], layers: [] as string[] }

  function setStyle(style: unknown) {
    styleLoaded = false
    // Not as a difference from the style there is: the data is added again when it has loaded.
    map.setStyle(style, { diff: false })
  }

  async function loadBasemap() {
    try {
      const signal = AbortSignal.any([disposed.signal, AbortSignal.timeout(BASEMAP_TIMEOUT_MS)])
      const response = await fetch(BASEMAP_STYLE, { signal })
      if (!response.ok) throw new Error(`The map style answered ${response.status}`)
      const style = await response.json()
      if (disposed.signal.aborted) return
      basemapSources = new Set(Object.keys(style.sources))
      basemapShown = false
      setStyle(style)
    } catch (error) {
      if (disposed.signal.aborted) return
      basemapMissing.value = true
      console.warn('No background map:', error)
    }
  }

  function removeData() {
    for (const layer of added.layers.splice(0)) map.removeLayer(layer)
    for (const source of added.sources.splice(0)) map.removeSource(source)
  }

  function addLayer(layer: { id: string; [key: string]: unknown }) {
    map.addLayer(layer)
    added.layers.push(layer.id)
  }

  function addData() {
    const sources = dataAsGeoJSONs.value.map((geojson, index) => {
      const id = `${DATA_ID_PREFIX}${index}`
      map.addSource(id, { type: 'geojson', data: geojson })
      added.sources.push(id)
      return id
    })
    const color = ['coalesce', ['get', 'color'], DEFAULT_COLOR]
    const ofType = (...types: string[]) => ['in', ['geometry-type'], ['literal', types]]
    for (const source of sources) {
      addLayer({
        id: `${source}-polygons`,
        type: 'fill',
        source,
        paint: { 'fill-color': color, 'fill-outline-color': color, 'fill-opacity': 0.3 },
        filter: ofType('Polygon', 'MultiPolygon'),
      })
    }
    for (const source of sources) {
      addLayer({
        id: `${source}-lines`,
        type: 'line',
        source,
        paint: { 'line-color': color },
        filter: ofType('LineString', 'MultiLineString', 'Polygon', 'MultiPolygon'),
      })
    }
    for (const source of sources) {
      addLayer({
        id: `${source}-points`,
        type: 'circle',
        source,
        paint: {
          'circle-radius': ['coalesce', ['get', 'radius'], DEFAULT_RADIUS],
          'circle-color': color,
        },
        filter: ofType('Point', 'MultiPoint'),
      })
    }
  }

  function fitToData(duration: number) {
    let bounds: any
    for (const geojson of dataAsGeoJSONs.value) {
      const box = boundingBox(geojson)
      if (box == null) continue
      bounds = bounds?.extend(box) ?? new maplibregl.LngLatBounds(box)
    }
    if (bounds != null) {
      map.fitBounds(bounds, { padding: FIT_PADDING, maxZoom: DEFAULT_MAX_MAP_ZOOM, duration })
    }
    fitted = true
  }

  map.on('style.load', () => {
    styleLoaded = true
    // A new style has none of the data.
    added.sources.length = added.layers.length = 0
    addData()
    // Not again when only the background changes: the user may have moved the map since.
    if (!fitted) fitToData(0)
  })
  map.on('error', (event: any) => {
    if (!basemapSources.has(event.sourceId)) {
      console.error('Map error:', event.error)
      return
    }
    basemapMissing.value = true
    // With nothing of the background to show, the countries serve better than an empty sheet.
    if (!basemapShown) {
      basemapSources = new Set()
      setStyle(plain())
    }
  })
  map.on('data', (event: any) => {
    if (event.tile == null || !basemapSources.has(event.sourceId)) return
    basemapShown = true
    basemapMissing.value = false
  })

  const popup = new maplibregl.Popup({
    anchor: 'top-left',
    closeButton: false,
    closeOnClick: false,
    className: 'tooltip',
    offset: 4,
  })
  map.on('mousemove', (event: any) => {
    // `queryRenderedFeatures` needs a loaded style.
    const label = styleLoaded && map.queryRenderedFeatures(event.point)[0]?.properties?.label
    if (label) popup.setLngLat(event.lngLat).setText(label).addTo(map)
    else popup.remove()
  })
  map.on('mouseout', () => popup.remove())

  watch(dataAsGeoJSONs, () => {
    fitted = false
    if (!styleLoaded) return
    removeData()
    addData()
    fitToData(500)
  })
  watch(
    () => config.size,
    () => map.resize(),
  )

  const retry = () => {
    if (basemapMissing.value) void loadBasemap()
  }
  window.addEventListener('online', retry)
  onScopeDispose(() => {
    window.removeEventListener('online', retry)
    disposed.abort()
    map.remove()
  })
  void loadBasemap()
}

let mapScope: EffectScope | undefined
watch(
  [mapNode, mapLibre],
  ([node, module]) => {
    mapScope?.stop()
    mapScope = undefined
    if (node == null || module == null) return
    basemapMissing.value = false
    failure.value = undefined
    mapScope = effectScope()
    try {
      mapScope.run(() => createMap(node, module))
    } catch (error) {
      // No WebGL 2, which MapLibre draws with.
      failure.value = 'The map cannot be drawn on this computer'
      console.error(error)
    }
  },
  { flush: 'post', immediate: true },
)
onScopeDispose(() => mapScope?.stop())
config.setToolbarOverlay(true)
</script>

<template>
  <component :is="mapLibre.MapLibreStyles" v-if="mapLibre" />
  <div class="GeoMap">
    <div ref="mapNode" class="GeoMapVisualization" @pointerdown.stop @wheel.stop.passive></div>
    <div v-if="failure || basemapMissing" class="notice">
      {{ failure ?? 'Background map unavailable' }}
    </div>
  </div>
</template>

<style scoped>
.GeoMap {
  position: relative;
  height: 100%;
}

.GeoMapVisualization {
  height: 100%;
}

.notice {
  position: absolute;
  bottom: 4px;
  left: 4px;
  padding: 1px 8px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.85);
  color: rgba(0, 0, 0, 0.6);
  font-size: 11px;
  pointer-events: none;
}

:deep(.tooltip) {
  & > .maplibregl-popup-content {
    background-color: rgb(252, 250, 245);
    font-size: 12px;
    border-radius: 14px;
    border-top-left-radius: 2px;
    font-family: var(--font-mono);
    font-variant-ligatures: var(--font-mono-readonly-variant-ligatures);
    font-feature-settings: var(--font-mono-readonly-feature-settings);
    color: rgba(0, 0, 0, 0.8);
    border: 1px solid rgb(200, 210, 210);
    /* This is required for it to show above the map's attribution. */
    z-index: 2;
  }

  & > .maplibregl-popup-tip {
    display: none;
  }
}

:deep(.maplibregl-map) {
  border-radius: var(--radius-default);
}
</style>
