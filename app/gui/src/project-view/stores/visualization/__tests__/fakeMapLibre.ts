/** @file A MapLibre that draws nothing and records what the map visualization does with it. */
import { vi } from 'vitest'
import { defineComponent } from 'vue'

/** A listener of a map event. */
type Handler = (event: any) => void

/** A map: what was added to it, and the events a test fires on it. */
export class FakeMap {
  static all: FakeMap[] = []
  private handlers = new Map<string, Handler[]>()
  /** The style given last: the one of the constructor, or of `setStyle`. */
  style: any
  sources = new Map<string, any>()
  layers: string[] = []
  fitBounds = vi.fn()
  resize = vi.fn()
  remove = vi.fn()
  queryRenderedFeatures = vi.fn(() => [])

  /** As `new Map(options)`. */
  constructor(readonly options: any) {
    FakeMap.all.push(this)
    this.load(options.style)
  }

  /** As MapLibre does it: a new style has none of what was added, and says when it is there. */
  private load(style: any) {
    this.style = style
    this.sources.clear()
    this.layers = []
    queueMicrotask(() => this.fire('style.load'))
  }

  /** As `Map.setStyle`. */
  setStyle(style: any) {
    this.load(style)
  }
  /** As `Map.on`. */
  on(name: string, handler: Handler) {
    this.handlers.set(name, [...(this.handlers.get(name) ?? []), handler])
  }
  /** Call the listeners of an event. */
  fire(name: string, event: object = {}) {
    for (const handler of this.handlers.get(name) ?? []) handler(event)
  }
  /** As `Map.addSource`. */
  addSource(id: string, source: any) {
    this.sources.set(id, source)
  }
  /** As `Map.removeSource`. */
  removeSource(id: string) {
    this.sources.delete(id)
  }
  /** As `Map.addLayer`. */
  addLayer(layer: { id: string }) {
    this.layers.push(layer.id)
  }
  /** As `Map.removeLayer`. */
  removeLayer(id: string) {
    this.layers = this.layers.filter((layer) => layer !== id)
  }
}

class FakeBounds {
  constructor(public box: number[]) {}
  extend(other: number[]) {
    const [w, s, e, n] = this.box
    return new FakeBounds([
      Math.min(w!, other[0]!),
      Math.min(s!, other[1]!),
      Math.max(e!, other[2]!),
      Math.max(n!, other[3]!),
    ])
  }
}

/** The styles that a `styles` component brings into a shadow root. */
export const FAKE_MAP_CSS = '.maplibregl-map { position: relative }'

/** What `loadMapLibre` of `builtins` gives. */
export const fakeMapLibre = {
  maplibregl: {
    Map: FakeMap,
    LngLatBounds: FakeBounds,
    Popup: class {
      setLngLat = () => this
      setText = () => this
      addTo = () => this
      remove = () => this
    },
  },
  countryShapes: { type: 'FeatureCollection', features: [] },
  MapLibreStyles: defineComponent({ styles: [FAKE_MAP_CSS], render: () => null }),
}

/** A style as OpenFreeMap's, with one source of tiles. */
export const REMOTE_STYLE = { version: 8, sources: { openmaptiles: {} }, layers: [] }
