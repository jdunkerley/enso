export { useVisualizationConfig } from '@/providers/visualizationConfig'
export { defineKeybinds } from '@/util/shortcuts'

// Maps. MapLibre GL comes with the IDE (a chunk of its own, loaded when a map is first shown), so
// that the map view that Standard.Visualization ships needs no CDN.
export const loadMapLibre = () => import('@/util/mapLibre')
