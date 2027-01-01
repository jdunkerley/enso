<script lang="ts">
import { useEvent } from '@/composables/events'
import { useVisualizationConfig } from '@/providers/visualizationConfig'
import { Ast } from '@/util/ast'
import { tryNumberToEnso } from '@/util/ast/abstract'
import { partition } from '@/util/data/array'
import { getComputedFont, getTextWidthByFont } from '@/util/measurement'
import { defineKeybinds } from '@/util/visualizationBuiltins'
import { computed, ref, shallowRef, watch, watchEffect, watchPostEffect } from 'vue'
import { fittingLabels, tickCount } from './ScatterplotVisualization/axisTicks'
import {
  brushFilterPattern,
  rowPattern,
  type SeriesRange,
} from './ScatterplotVisualization/scatterNodes'
import { seriesColors, seriesEntries } from './ScatterplotVisualization/scatterSeries'
import {
  inOneZone,
  temporalBounds,
  temporalDate,
  temporalRange,
  type TemporalValue,
} from './ScatterplotVisualization/scatterTemporal'
import type { ToolbarItem } from './toolbar'
import { findAction, parseVizActions, plainActionToolbar } from './vizActions'

export const name = 'Scatter Plot'
export const icon = 'points'
export const dataType = 'Standard.Visualization.Viz_Table.Viz_Table'

// The number of points to display by default.
const DEFAULT_LIMIT = 15000

export const defaultPreprocessor = [
  'Standard.Visualization.Scatter_Plot',
  'process_to_json_text',
  'Nothing',
  DEFAULT_LIMIT.toString(),
] as const

const bindings = defineKeybinds('scatterplot-visualization', {
  zoomToSelected: ['Mod+A'],
})

/**
 * A d3.js Scatterplot visualization.
 *
 * To pan use the scroll wheel, or drag with the middle button.
 * To zoom use the scroll wheel with ctrl (or pinch), or drag with the right button.
 * To select, enable selection in the toolbar and drag with the left button.
 * To deselect click outside of selection.
 * To zoom into selection click "Zoom to Selected" or press ctrl/cmd+a.
 * To zoom out click "Reset scatterplot view", or press ctrl/cmd+a without a selection.
 *
 * Data format (JSON):
 * {
 *  "axis":{
 *     "x":{"label":"x-axis label","scale":"linear"},
 *     "y":{"label":"y-axis label","scale":"logarithmic"},
 *  },
 *  "focus":{"x":1.7,"y":2.1,"zoom":3.0},
 *  "points":{"labels":"visible" | "invisible"},
 *  "x_column":"column shown as x" | null (row numbers),
 *  "x_columns":["column that can be chosen as x", ...],
 *  "data":[
 *     {"x":0.1,"y":0.7,"label":"foo","color":"FF0000","shape":"circle","size":0.2},
 *     ...
 *     {"x":0.4,"y":0.2,"label":"baz","color":"0000FF","shape":"square","size":0.3}
 *  ]
 * }
 */

interface Data {
  axis: AxesConfiguration
  focus: Focus | undefined
  points: PointsConfiguration
  data: Point[]
  isTimeSeries: boolean
  x_value_type: string
  is_multi_series: boolean
  error_message: string | null
  /** The table's column shown as x: `null` for row numbers, `undefined` for a value with none. */
  x_column: string | null | undefined
  /** The table's columns the user can choose as x. */
  x_columns: string[]
}

interface Focus {
  x: number
  y: number
  zoom: number
}

interface Point {
  x: number | TemporalValue | Date
  y: number
  label?: string
  color?: string
  shape?: string
  size?: number
  series?: string
  row_number: number
  /** A date or time x as Enso sent it, which the node of a selection is written from. */
  temporal?: TemporalValue
}

interface PointsConfiguration {
  labels: string
}

enum ScaleType {
  Linear = 'linear',
  Logarithmic = 'logarithmic',
  Time = 'time',
}

interface AxisConfiguration {
  label: string
  scale?: ScaleType
}

interface AxesConfiguration {
  x: AxisConfiguration
  y: AxisConfiguration
}

interface Color {
  red: number
  green: number
  blue: number
}
</script>

<script setup lang="ts">
const d3 = await import('d3')

const props = defineProps<{ data: Partial<Data> | number[] }>()

const config = useVisualizationConfig()

const vizActions = computed(() => parseVizActions(props.data))
const brushAction = computed(() => findAction(vizActions.value, 'brush_filter'))
const rowAction = computed(() => findAction(vizActions.value, 'open_row'))

// Font size for the multi-series legend labels (distinct from the axis labels, which are
// measured with their actual rendered font — see `labelFont` below).
const LEGEND_LABEL_FONT_SIZE_PX = '10px'
const POINT_LABEL_PADDING_X_PX = 7
const POINT_LABEL_PADDING_Y_PX = 2
// The font d3 gives an axis' tick labels.
const TICK_FONT = '10px sans-serif'
// How far from its axis d3 puts a tick label, and the room the y axis' title takes at the edge.
const TICK_LABEL_OFFSET_PX = 9
const Y_TITLE_ROOM_PX = 18
const ANIMATION_DURATION_MS = 400
const VISIBLE_POINTS = 'visible'
const ACCENT_COLOR: Color = { red: 78, green: 165, blue: 253 }
const SIZE_SCALE_MULTIPLER = 50
const DEFAULT_FILL_COLOR = `rgba(${ACCENT_COLOR.red},${ACCENT_COLOR.green},${ACCENT_COLOR.blue},0.8)`

const ZOOM_EXTENT = [0.5, 20] satisfies d3.BrushSelection
const RIGHT_BUTTON = 2
const MID_BUTTON = 1
const MID_BUTTON_CLICKED = 4
const SCROLL_WHEEL = 0

const SHAPE_TO_SYMBOL: Record<string, d3.SymbolType> = {
  cross: d3.symbolCross,
  diamond: d3.symbolDiamond,
  square: d3.symbolSquare,
  star: d3.symbolStar,
  triangle: d3.symbolTriangle,
}

const data = computed<Data>(() => {
  let rawData = props.data
  const unfilteredData =
    Array.isArray(rawData) ?
      // eslint-disable-next-line camelcase
      rawData.map((y, index) => ({ x: index, y, row_number: index }))
    : (rawData.data ?? [])
  let data: Point[]
  const isTimeSeries: boolean =
    'x_value_type' in rawData ?
      rawData.x_value_type === 'Time' ||
      rawData.x_value_type === 'Date' ||
      rawData.x_value_type === 'Date_Time'
    : false
  if (isTimeSeries) {
    data = unfilteredData
      .filter((point) => typeof point.y === 'number' && !Number.isNaN(point.y))
      .map((point) => {
        const temporal = point.x as TemporalValue
        return { ...point, x: temporalDate(temporal), temporal }
      })
  } else {
    data = unfilteredData.filter(
      (point) =>
        typeof point.x === 'number' &&
        !Number.isNaN(point.x) &&
        typeof point.y === 'number' &&
        !Number.isNaN(point.y),
    )
  }
  if (Array.isArray(rawData)) {
    rawData = {}
  }

  const axis: AxesConfiguration =
    rawData.axis && 'x' in rawData.axis && 'y' in rawData.axis ?
      rawData.axis
    : {
        x: { label: '', scale: isTimeSeries ? ScaleType.Time : ScaleType.Linear },
        y: { label: '', scale: ScaleType.Linear },
      }
  const points = rawData.points ?? { labels: 'visible' }
  const focus: Focus | undefined = rawData.focus
  // eslint-disable-next-line camelcase
  const is_multi_series: boolean = !!rawData.is_multi_series
  // eslint-disable-next-line camelcase
  const error_message: string | null = rawData.error_message || null
  return {
    axis,
    points,
    data,
    focus,
    // eslint-disable-next-line camelcase
    is_multi_series,
    // eslint-disable-next-line camelcase
    x_value_type: rawData.x_value_type || '',
    // eslint-disable-next-line camelcase
    error_message,
    isTimeSeries,
    // eslint-disable-next-line camelcase
    x_column: rawData.x_column,
    // eslint-disable-next-line camelcase
    x_columns: rawData.x_columns ?? [],
  }
})

const containerNode = ref<HTMLElement>()
const pointsNode = ref<SVGGElement>()
const xAxisNode = ref<SVGGElement>()
const yAxisNode = ref<SVGGElement>()
const zoomNode = ref<SVGGElement>()
const brushNode = ref<SVGGElement>()
const legendNode = ref<SVGGElement>()
// The y-axis label is always rendered (unlike the x-axis label, which is conditional), so it is
// used as the source of the computed font for measuring both axis labels. This mirrors
// `AutoSizedInput.vue`, reading the font the label actually renders with instead of guessing at
// a literal font string that can drift from the CSS.
const yLabelNode = ref<SVGTextElement>()

const d3Points = computed(() => d3.select(pointsNode.value))
const d3XAxis = computed(() => d3.select(xAxisNode.value))
const d3YAxis = computed(() => d3.select(yAxisNode.value))
const d3Zoom = computed(() => d3.select(zoomNode.value))
const d3Brush = computed(() => d3.select(brushNode.value))
const d3Legend = computed(() => d3.select(legendNode.value))

const brushExtent = ref<d3.BrushSelection>()
const limit = ref(DEFAULT_LIMIT)
function savedName(setting: string) {
  const value = config.getSetting(setting)
  return typeof value === 'string' ? value : undefined
}
/** The column the user chose for x, if any. It is kept while the data has no such column. */
const xColumn = computed(() => savedName('xColumn'))
/** `[xMin, xMax, yMin, yMax]`, as Enso takes them; dates and times are Enso code. */
type Bounds = [number | string, number | string, number, number]
const zoomBounds = shallowRef<{ of: string | undefined; bounds: Bounds }>()
/** The zoom, which is of one x column's values: the choice may change under it, by undo say. */
const bounds = computed({
  get: () => (zoomBounds.value?.of === xColumn.value ? zoomBounds.value?.bounds : undefined),
  set: (value) => (zoomBounds.value = value && { of: xColumn.value, bounds: value }),
})
const focus = ref<Focus>()
const shouldAnimate = ref(false)
const xDomain = ref<number[] | Date[]>([0, 1])
const yDomain = ref<number[] | Date[]>([0, 1])
const selectionEnabled = ref(false)
const createNewFilterNodeEnabled = ref(false)

const isBrushing = computed(() => brushExtent.value != null)

function axisD3Scale(axis: AxisConfiguration | undefined) {
  return axis?.scale === ScaleType.Logarithmic ? d3.scaleLog() : d3.scaleLinear()
}

const xScale = computed(() =>
  axisD3Scale(data.value.axis.x).domain(xDomain.value).range([0, boxWidth.value]),
)
const yScale = computed(() =>
  axisD3Scale(data.value.axis.y).domain(yDomain.value).range([boxHeight.value, 0]),
)

const xScaleTime = computed(() => d3.scaleTime().domain(xDomain.value).range([0, boxWidth.value]))

const symbol: d3.Symbol<unknown, Point> = d3.symbol()

const animationDuration = computed(() => (shouldAnimate.value ? ANIMATION_DURATION_MS : 0))
const baseMargin = computed(() => {
  const xLabel = data.value.axis.x.label
  const yLabel = data.value.axis.y.label
  if (xLabel == null && yLabel === null) {
    return { top: 20, right: 20, bottom: 20, left: 45 }
  } else if (yLabel == null) {
    return { top: 10, right: 20, bottom: 35, left: 35 }
  } else if (xLabel == null) {
    return { top: 20, right: 10, bottom: 20, left: 55 }
  } else {
    return { top: 10, right: 10, bottom: 35, left: 55 }
  }
})
const width = computed(() => config.size.x)
const height = computed(() => config.size.y)

const boxHeight = computed(() =>
  Math.max(0, height.value - baseMargin.value.top - baseMargin.value.bottom),
)
/** `baseMargin`, widened on the left for y labels too long for it. */
const margin = computed(() => {
  const format = yScale.value.tickFormat(yTicks.value)
  const widest = yScale.value
    .ticks(yTicks.value)
    .reduce((w, tick) => Math.max(w, getTextWidthByFont(format(tick), TICK_FONT)), 0)
  const needed = widest + TICK_LABEL_OFFSET_PX + (data.value.axis.y.label ? Y_TITLE_ROOM_PX : 2)
  const left = Math.max(baseMargin.value.left, Math.min(Math.ceil(needed), width.value / 2))
  return { ...baseMargin.value, left }
})
const boxWidth = computed(() => Math.max(0, width.value - margin.value.left - margin.value.right))
const xTicks = computed(() => {
  switch (data.value.x_value_type) {
    case 'Time':
    case 'Date':
    case 'Date_Time':
      return boxWidth.value / 80
    default:
      return boxWidth.value / 40
  }
})

const yTicks = computed(() => boxHeight.value / 20)
// Read the computed font of the (always-rendered) y-axis label element, so measurement uses
// whatever font actually renders instead of a literal that can go stale (see `AutoSizedInput.vue`
// for the same pattern). Both axis labels share the same font, as neither sets its own.
// This only re-evaluates when `yLabelNode` itself changes (i.e. on mount), not on every render:
// that's fine, since the label's font isn't theme-dependent, and a font that loads later is
// already handled by `getTextWidthByFont`'s own `document.fonts` tracking.
const labelFont = computed(() => (yLabelNode.value ? getComputedFont(yLabelNode.value) : ''))
const xLabelLeft = computed(
  () =>
    margin.value.left +
    boxWidth.value / 2 -
    getTextWidthByFont(data.value.axis.x.label, labelFont.value) / 2,
)
const xLabelTop = computed(() => boxHeight.value + margin.value.top + 20)
const yLabelLeft = computed(
  () => -boxHeight.value / 2 + getTextWidthByFont(data.value.axis.y.label, labelFont.value) / 2,
)
const yLabelTop = computed(() => -margin.value.left + 15)
const xTickFormat = computed(() => {
  switch (data.value.x_value_type) {
    case 'Time':
      return '%H:%M:%S'
    case 'Date':
      return '%d/%m/%Y'
    default:
      return '%d/%m/%Y %H:%M:%S'
  }
})
const series = computed(() => seriesEntries(data.value.axis))
const seriesLabels = computed(() => series.value.map((entry) => entry.label))

const yLabelText = computed(() => {
  if (!data.value.is_multi_series) {
    return data.value.axis.y.label
  }
  return ySelected.value === 'none' ? null : ySelected.value
})
const isUsingIndexForX = computed(() => data.value.axis.x.label === 'index')

watchEffect(() => {
  const boundsExpression =
    bounds.value != null ?
      Ast.Vector.tryBuild(bounds.value, (bound, module) =>
        typeof bound === 'number' ?
          tryNumberToEnso(bound, module)
        : Ast.parseExpression(bound, module),
      )
    : undefined
  config.setPreprocessor(
    'Standard.Visualization.Scatter_Plot',
    'process_to_json_text',
    boundsExpression?.code() ?? 'Nothing',
    limit.value.toString(),
    ...(xColumn.value != null ? [Ast.TextLiteral.new(xColumn.value).code()] : []),
  )
})

watchEffect(() => (focus.value = data.value.focus))

/**
 * Helper function calculating extreme values and paddings to make sure data will fit nicely.
 *
 * It traverses through data getting minimal and maximal values, and calculates padding based on
 * span calculated from above values, multiplied by 10% so that the plot is a little bit smaller
 * than the container.
 */
const extremesAndDeltas = computed(() => {
  let yMin: number
  let yMax: number
  if (data.value.is_multi_series) {
    const axis = data.value.axis
    const series = Object.keys(axis).filter((s) => s != 'x')
    const allYValues = series.flatMap((s) =>
      data.value.data.map((d) => d[s as keyof Point]),
    ) as number[]
    yMin = Math.min(...allYValues)
    yMax = Math.max(...allYValues)
  } else {
    ;[yMin = 0, yMax = 0] = d3.extent(data.value.data, (point) => point.y)
  }

  const [xMin = 0, xMax = 0] = d3.extent(data.value.data, (point) => point.x as number)
  const dx = Number(xMax) - Number(xMin)
  const dy = yMax - yMin
  const paddingX = 0.1 * dx
  const paddingY = 0.1 * dy
  return { xMin, xMax, yMin, yMax, paddingX, paddingY, dx, dy }
})

let startX = 0
let startY = 0
let actionStartXScale = xScale.value.copy()
let actionStartYScale = yScale.value.copy()

const zoom = computed(() =>
  d3
    .zoom<SVGGElement, unknown>()
    .filter((event: Event) => {
      if (
        event instanceof MouseEvent &&
        event.type === 'mousedown' &&
        (event.button === RIGHT_BUTTON || event.button === MID_BUTTON)
      ) {
        return true
      } else if (
        event instanceof WheelEvent &&
        event.type === 'wheel' &&
        event.button === SCROLL_WHEEL
      ) {
        return true
      } else {
        return false
      }
    })
    .wheelDelta((event) => {
      const minDelta = 0.002
      const medDelta = 0.05
      const maxDelta = 1
      const wheelSpeedMultiplier =
        event.deltaMode === 1 ? medDelta
        : event.deltaMode ? maxDelta
        : minDelta
      // d3 drops an event without a delta, so one that only goes sideways needs one, too.
      return -(event.deltaY || event.deltaX) * wheelSpeedMultiplier
    })
    .scaleExtent(ZOOM_EXTENT)
    .extent([
      [0, 0],
      [boxWidth.value, boxHeight.value],
    ])
    .on('zoom', zoomed)
    .on('start', startZoom),
)
watchEffect(() => d3Zoom.value.call(zoom.value))

/** Helper function called on pan/scroll. */
function zoomed(event: d3.D3ZoomEvent<Element, unknown>) {
  shouldAnimate.value = false
  const xScale_ = xScale.value
  const yScale_ = yScale.value

  function innerRescale(distanceScale: d3.ZoomTransform) {
    xDomain.value = distanceScale.rescaleX(xScale_).domain()
    yDomain.value = distanceScale.rescaleY(yScale_).domain()
  }

  function getScaleForZoom(scale: number) {
    return d3.zoomIdentity
      .translate(startX - margin.value.left, startY - margin.value.top)
      .scale(scale)
      .translate(-startX + margin.value.left, -startY + margin.value.top)
  }

  if (event.sourceEvent instanceof MouseEvent && event.sourceEvent.buttons === RIGHT_BUTTON) {
    xScale_.domain(actionStartXScale.domain())
    yScale_.domain(actionStartYScale.domain())
    const rmbDivider = 100
    const zoomAmount = rmbZoomValue(event.sourceEvent) / rmbDivider
    const distanceScale = getScaleForZoom(Math.exp(zoomAmount))
    innerRescale(distanceScale)
  } else if (event.sourceEvent instanceof WheelEvent) {
    if (event.sourceEvent.ctrlKey) {
      const pinchDivider = 100
      const zoomAmount = -event.sourceEvent.deltaY / pinchDivider
      const distanceScale = getScaleForZoom(Math.exp(zoomAmount))
      innerRescale(distanceScale)
    } else {
      const distanceScale = d3.zoomIdentity.translate(
        -event.sourceEvent.deltaX,
        -event.sourceEvent.deltaY,
      )
      innerRescale(distanceScale)
    }
  } else if (
    event.sourceEvent instanceof MouseEvent &&
    event.sourceEvent.buttons === MID_BUTTON_CLICKED
  ) {
    const movementFactor = 2
    const distanceScale = d3.zoomIdentity.translate(
      event.sourceEvent.movementX / movementFactor,
      event.sourceEvent.movementY / movementFactor,
    )
    innerRescale(distanceScale)
  } else {
    innerRescale(event.transform)
  }
}

/**
 * Return the zoom value computed from the initial right-mouse-button event to the current
 * right-mouse event.
 */
function rmbZoomValue(event: MouseEvent | WheelEvent | undefined) {
  const dX = (event?.offsetX ?? 0) - startX
  const dY = (event?.offsetY ?? 0) - startY
  return dX - dY
}

/** Helper function called when starting to pan/scroll. */
function startZoom(event: d3.D3ZoomEvent<Element, unknown>) {
  startX = event.sourceEvent?.offsetX ?? 0
  startY = event.sourceEvent?.offsetY ?? 0
  actionStartXScale = xScale.value.copy()
  actionStartYScale = yScale.value.copy()
}

const brush = computed(() => {
  if (!selectionEnabled.value) {
    return d3.brush().extent([
      [0, 0],
      [0, 0],
    ])
  }

  return d3
    .brush()
    .extent([
      [0, 0],
      [boxWidth.value, boxHeight.value],
    ])
    .on('start brush', (event: d3.D3BrushEvent<unknown>) => {
      brushExtent.value = event.selection ?? undefined
      createNewFilterNodeEnabled.value = true
    })
})

watchEffect(() => {
  if (selectionEnabled.value && brush.value) {
    d3Brush.value.call(brush.value)
  } else {
    d3Brush.value.on('.brush', null)
    d3Brush.value.style('cursor', 'default')
    if (brush.value) {
      d3Brush.value.call(brush.value)
    }
  }
})

watch([boxWidth, boxHeight], () => (shouldAnimate.value = false))

// A selection is of ranges of the data, but the brush holds pixels. A new box size stretches the
// scales over it (their domains stay), so stretching the rectangle keeps it on the same ranges.
watch(
  [boxWidth, boxHeight],
  ([width, height], [oldWidth, oldHeight]) => {
    const selection = brushExtent.value as [[number, number], [number, number]] | undefined
    if (selection == null || !width || !height || !oldWidth || !oldHeight) return
    const stretched = selection.map(
      ([x, y]) => [(x * width) / oldWidth, (y * height) / oldHeight] as [number, number],
    ) as [[number, number], [number, number]]
    // Set here: with selection switched off the brush reports no move of its rectangle.
    brushExtent.value = stretched
    d3Brush.value.call(brush.value.move, stretched)
  },
  // After the brush has its new extent.
  { flush: 'post' },
)

/** Helper function to match a d3 shape from its name. */
function matchShape(d: Point) {
  return d.shape != null ? (SHAPE_TO_SYMBOL[d.shape] ?? d3.symbolCircle) : d3.symbolCircle
}

watchEffect(() => {
  // Update the axes in d3.
  const { xMin, xMax, yMin, yMax, paddingX, paddingY, dx, dy } = extremesAndDeltas.value
  const focus_ = focus.value
  if (focus_?.x != null && focus_.y != null && focus_.zoom != null) {
    const newPaddingX = dx * (1 / (2 * focus_.zoom))
    const newPaddingY = dy * (1 / (2 * focus_.zoom))
    xDomain.value = [focus_.x - newPaddingX, focus_.x + newPaddingX]
    yDomain.value = [focus_.y - newPaddingY, focus_.y + newPaddingY]
  } else {
    xDomain.value = [Number(xMin) - paddingX, Number(xMax) + paddingX]
    yDomain.value = [yMin - paddingY, yMax + paddingY]
  }
})

// ==============
// === Update ===
// ==============

// === Update x axis ===

/** The x axis: as many ticks as have room for their labels, which none overlaps or leaves the plot. */
function xAxis<D extends Date | d3.NumberValue>(
  scale: d3.AxisScale<D> & { ticks(count: number): D[] },
  formatFor: (count: number) => (value: D) => string,
) {
  const positions = (count: number) => scale.ticks(count).map((tick) => scale(tick)!)
  const widths = (count: number) => {
    const ticks = scale.ticks(count)
    const format = formatFor(count)
    return (i: number) => getTextWidthByFont(format(ticks[i]!), TICK_FONT)
  }
  const count = tickCount(xTicks.value, positions, widths)
  const format = formatFor(count)
  const labelled = fittingLabels(positions(count), widths(count), [
    -margin.value.left,
    boxWidth.value + margin.value.right,
  ])
  return d3
    .axisBottom<D>(scale)
    .tickValues(scale.ticks(count))
    .tickFormat((tick, i) => (labelled.has(i) ? format(tick) : ''))
}

watchPostEffect(() => {
  const axis = d3XAxis.value.transition().duration(animationDuration.value)
  if (data.value.isTimeSeries) {
    axis.call(xAxis<Date>(xScaleTime.value, () => d3.timeFormat(xTickFormat.value)))
  } else {
    const scale = xScale.value
    axis.call(xAxis<d3.NumberValue>(scale, (count) => scale.tickFormat(count)))
  }
})

// === Update y axis ===

watchPostEffect(() =>
  d3YAxis.value
    .transition()
    .duration(animationDuration.value)
    .call(d3.axisLeft(yScale.value).ticks(yTicks.value)),
)

function getPlotData(data: Data): Point[] {
  const axis = data.axis
  if (data.is_multi_series) {
    const series = Object.keys(axis).filter((s) => s != 'x')
    const transformedData = series.flatMap((s) =>
      data.data.map((d) => ({
        ...d,
        x: d.x,
        y: d[s as keyof Point] as number,
        series: s,
      })),
    )
    return transformedData
  }
  return data.data
}

const errorMessage = computed(() => data.value.error_message)

/** The keys under which a row holds the values of its series. */
const seriesKeys = computed(() =>
  data.value.is_multi_series ? Object.keys(data.value.axis).filter((key) => key != 'x') : ['y'],
)

const seriesValue = (row: Point, key: string): unknown => row[key as keyof Point]

/**
 * The rows with a point drawn inside the brush's rectangle, in any series; `undefined` with no
 * selection.
 */
const selectedRows = computed(() => {
  if (brushExtent.value == null) return undefined
  const [[left, top], [right, bottom]] = brushExtent.value as [[number, number], [number, number]]
  const xScale_ = data.value.isTimeSeries ? xScaleTime.value : xScale.value
  return data.value.data.filter((row) => {
    const x = xScale_(Number(row.x))
    if (!(x >= left && x <= right)) return false
    return seriesKeys.value.some((key) => {
      const value = seriesValue(row, key)
      if (typeof value !== 'number') return false
      const y = yScale.value(value)
      return y >= top && y <= bottom
    })
  })
})

/**
 * The range of each series over `rows`. A series with a value missing in them has none: the range
 * would drop that row.
 */
function seriesRanges(rows: Point[]): SeriesRange[] {
  const axis = data.value.axis
  return seriesKeys.value.flatMap((key) => {
    const values = rows.map((row) => seriesValue(row, key))
    if (!values.every((value): value is number => Number.isFinite(value))) return []
    const column = axis[key as keyof AxesConfiguration].label
    return [[column, Math.min(...values), Math.max(...values)] as const]
  })
}

/**
 * The x bounds and the series' ranges of the node of the selected rows, or of all the rows shown
 * with no selection; `undefined` when there are none to write.
 */
const filterBounds = computed(() => {
  // Row numbers are not a column to filter by.
  if (data.value.x_column === null) return undefined
  const rows = selectedRows.value ?? data.value.data
  if (rows.length === 0) return undefined
  const series = seriesRanges(rows)
  if (!data.value.isTimeSeries) {
    const xItems = rows.map((d) => d.x as number)
    return { x: [Math.min(...xItems), Math.max(...xItems)] as const, series }
  }
  const code = temporalBounds(rows.flatMap((d) => d.temporal ?? []))
  if (code == null) return undefined
  const [min, max] = code.map(
    (text) => (module: Ast.MutableModule) => Ast.parseExpression(text, module)!,
  )
  return { x: [min!, max!] as const, series }
})

const createNewFilterNode = () => {
  const action = brushAction.value
  const bounds_ = filterBounds.value
  if (action == null || bounds_ == null) return
  const pattern = brushFilterPattern(action, data.value.axis.x.label, bounds_.x, bounds_.series)
  if (pattern) config.createNodes({ content: pattern, commit: true })
}

function createNode(rowNumber: number) {
  const action = rowAction.value
  const pattern = action && rowPattern(action, rowNumber)
  if (pattern) config.createNodes({ content: pattern, commit: true })
}

function formatXPoint(x: Date | number | TemporalValue) {
  if (data.value.isTimeSeries && x instanceof Date) {
    switch (data.value.x_value_type) {
      case 'Time':
        return x.toTimeString()
      case 'Date':
        return x.toISOString()
      default:
        return x.toString()
    }
  }
  return x
}

function getTooltipMessage(point: Point) {
  if (data.value.is_multi_series) {
    const axis = data.value.axis
    const label =
      point.series && point.series in axis ?
        axis[point.series as keyof AxesConfiguration].label
      : ''
    return `${formatXPoint(point.x)}, ${point.y}, ${label} - Double click to inspect point`
  }
  return `${formatXPoint(point.x)}, ${point.y} - Double click to inspect point`
}

// === Update contents ===

watchPostEffect(() => {
  const xScale_ = data.value.isTimeSeries ? xScaleTime.value : xScale.value
  const yScale_ = yScale.value

  const allPlotData = getPlotData(data.value)
  const [circleData, symbolData] = partition(allPlotData, (p) => (p.shape || 'circle') === 'circle')
  const labelsData =
    data.value.points.labels !== VISIBLE_POINTS ?
      []
    : allPlotData.filter((d) => d.label != null && d.label !== '')

  // Points and legend both look a series' colour up by its axis key, never by its label.
  const color = seriesColors(series.value, d3.schemeCategory10, DEFAULT_FILL_COLOR)

  const colorScale =
    data.value.is_multi_series ?
      (d: Point) => color(d.series ?? '')
    : (d: Point) => d.color ?? DEFAULT_FILL_COLOR

  // Circles
  d3Points.value
    .selectAll<SVGCircleElement, Point>('circle')
    .data(circleData, (pt) => pt.row_number)
    .join((enter) =>
      enter
        .append('circle')
        .attr('class', 'scatterPoint')
        .on('dblclick', (d: any) => {
          createNode(d.srcElement.__data__.row_number)
        })
        .on('mouseover', (event, d) => {
          d3.select(event.currentTarget).append('title').text(getTooltipMessage(d))
        })
        .on('mouseout', (event) => {
          d3.select(event.currentTarget).select('title').remove()
        }),
    )
    .style('fill', colorScale)
    .attr('r', (d) => ((d.size ?? 0.15) * SIZE_SCALE_MULTIPLER) / 5)
    .attr('cx', (d: Point) => xScale_(Number(d.x)))
    .attr('cy', (d: Point) => yScale_(d.y))

  // Symbols
  d3Points.value
    .selectAll<SVGPathElement, Point>('path')
    .data(symbolData, (pt) => pt.row_number)
    .join((enter) =>
      enter
        .append('path')
        .attr('class', 'scatterPoint')
        .on('dblclick', (d: any) => {
          createNode(d.srcElement.__data__.row_number)
        })
        .on('mouseover', (event, d) => {
          d3.select(event.currentTarget).append('title').text(getTooltipMessage(d))
        })
        .on('mouseout', (event) => {
          d3.select(event.currentTarget).select('title').remove()
        }),
    )
    .style('--color', colorScale)
    .attr(
      'd',
      symbol.type(matchShape).size((d) => (d.size ?? 0.15) * SIZE_SCALE_MULTIPLER),
    )
    .attr('transform', (d: Point) => `translate(${xScale_(Number(d.x))}, ${yScale_(d.y)})`)

  // Render the points labels
  d3Points.value
    .selectAll<SVGPathElement, Point>('text')
    .data(labelsData, (pt) => pt.row_number)
    .join((enter) => enter.append('text').attr('class', 'label'))
    .text((d) => d.label ?? '')
    .attr('x', (d) => xScale_(Number(d.x)) + POINT_LABEL_PADDING_X_PX)
    .attr('y', (d) => yScale_(d.y) + POINT_LABEL_PADDING_Y_PX)

  // Render the Legend
  if (data.value.is_multi_series) {
    const formatLabel = (lbl: string) => (lbl.length > 15 ? `${lbl.substring(0, 15)}...` : lbl)

    d3Legend.value
      .selectAll('circle')
      .data(series.value)
      .join((enter) => enter.append('circle').attr('r', 5).attr('cy', 9))
      .attr('cx', (d, i) => 90 + i * 120)
      .style('fill', (d) => color(d.key))

    d3Legend.value
      .selectAll('text')
      .data(series.value)
      .join((enter) =>
        enter
          .append('text')
          .attr('y', 10)
          .style('font-size', LEGEND_LABEL_FONT_SIZE_PX)
          .attr('alignment-baseline', 'middle'),
      )
      .attr('x', (d, i) => 100 + i * 120)
      .text((d) => formatLabel(d.label))
      .call((labels) => labels.append('title').text((d) => d.label))
  } else {
    d3Legend.value.selectAll('*').remove()
  }
})

// ======================
// === Event handlers ===
// ======================

function endBrushing() {
  brushExtent.value = undefined
  d3Brush.value.call(brush.value.move, null)
}

useEvent(document, 'click', endBrushing)
useEvent(document, 'auxclick', endBrushing)
useEvent(document, 'contextmenu', endBrushing)
useEvent(document, 'scroll', endBrushing)

/**
 * A rectangle's edges are wall clocks, which for date-times of more than one zone are not in their
 * order in time: there is no zoom then.
 */
const canZoom = computed(() => inOneZone(data.value.data.flatMap((point) => point.temporal ?? [])))

/**
 * Zoom into the selected area of the plot.
 *
 * Based on https://www.d3-graph-gallery.com/graph/interactivity_brush.html
 * Section "Brushing for zooming".
 */
function zoomToSelected(override?: boolean) {
  const shouldZoomToSelected = override ?? isBrushing.value
  if (shouldZoomToSelected && !canZoom.value) return
  shouldAnimate.value = true
  focus.value = undefined
  if (!shouldZoomToSelected) {
    shouldAnimate.value = true
    focus.value = undefined
    bounds.value = undefined
    limit.value = DEFAULT_LIMIT
    xDomain.value = [
      Number(extremesAndDeltas.value.xMin) - extremesAndDeltas.value.paddingX,
      Number(extremesAndDeltas.value.xMax) + extremesAndDeltas.value.paddingX,
    ]
    yDomain.value = [
      extremesAndDeltas.value.yMin - extremesAndDeltas.value.paddingY,
      extremesAndDeltas.value.yMax + extremesAndDeltas.value.paddingY,
    ]
  } else {
    if (
      brushExtent.value == null ||
      !Array.isArray(brushExtent.value[0]) ||
      !Array.isArray(brushExtent.value[1])
    )
      return
    const xScale_ = xScale.value
    const yScale_ = yScale.value
    const [[xMinRaw, yMaxRaw], [xMaxRaw, yMinRaw]] = brushExtent.value
    const xMin = xScale_.invert(xMinRaw)
    const xMax = xScale_.invert(xMaxRaw)
    const yMin = yScale_.invert(yMinRaw)
    const yMax = yScale_.invert(yMaxRaw)
    const temporal = data.value.data[0]?.temporal
    const [from, to] =
      temporal ? temporalRange(Number(xMin), Number(xMax), temporal) : [Number(xMin), Number(xMax)]
    bounds.value = [from, to, yMin, yMax]
    xDomain.value = [xMin, xMax]
    yDomain.value = [yMin, yMax]
  }
  endBrushing()

  if (!isUsingIndexForX.value && !data.value.isTimeSeries) {
    createNewFilterNodeEnabled.value = true
  }
  if (!override) {
    createNewFilterNodeEnabled.value = false
  }
}

useEvent(document, 'keydown', bindings.handler({ zoomToSelected: () => zoomToSelected() }))

const AUTOMATIC_X = 'auto'
/** An option's key: a column may be called anything, `auto` included. */
const columnKey = (column: string) => `column:${column}`

const xSelected = computed({
  get: () =>
    xColumn.value != null && data.value.x_columns.includes(xColumn.value) ?
      columnKey(xColumn.value)
    : AUTOMATIC_X,
  set: (key: string) => {
    if (key === xSelected.value) return
    config.setSetting(
      'xColumn',
      data.value.x_columns.find((column) => columnKey(column) === key),
    )
    resetViewOfX()
  },
})

/** A zoom or a selection is of the column shown as x, and is nothing to another. */
function resetViewOfX() {
  shouldAnimate.value = false
  bounds.value = undefined
  limit.value = DEFAULT_LIMIT
  createNewFilterNodeEnabled.value = false
  endBrushing()
}

// The column shown also changes by itself, when the chosen one comes or goes.
watch(() => data.value.x_column, resetViewOfX, { flush: 'post' })

const canChooseX = computed(
  () =>
    xSelected.value !== AUTOMATIC_X ||
    data.value.x_columns.some((column) => column !== data.value.x_column),
)

const createXSelectionButton = (): ToolbarItem => ({
  type: 'textSelectionMenu',
  selectedTextOption: xSelected,
  title: 'Choose X Axis Column',
  heading: 'X Axis: ',
  options: Object.fromEntries([
    [AUTOMATIC_X, { label: 'Automatic' }],
    ...data.value.x_columns.map((column) => [columnKey(column), { label: column }]),
  ]),
})

const yAxisSelected = computed(() => savedName('yLabel') ?? 'none')
/** The series named on the y axis: none once it is no longer a series. */
const ySelected = computed({
  get: () => (seriesLabels.value.includes(yAxisSelected.value) ? yAxisSelected.value : 'none'),
  set: (label: string) => config.setSetting('yLabel', label === 'none' ? undefined : label),
})

const createYSelectionButton = (): ToolbarItem => ({
  type: 'textSelectionMenu',
  selectedTextOption: ySelected,
  title: 'Choose Y Axis Label',
  heading: 'Y Axis Label: ',
  options: Object.fromEntries([
    ['none', { label: 'No Label' }],
    ...seriesLabels.value.map((label) => [label, { label }]),
  ]),
})

function useScatterplotVizToolbar() {
  return computed<ToolbarItem[]>(() => [
    {
      icon: 'select',
      title: 'Enable Selection',
      toggle: selectionEnabled,
    },
    {
      icon: 'zoom',
      title: 'Zoom to Selected',
      disabled: () => brushExtent.value == null || !canZoom.value,
      onClick: zoomToSelected,
    },
    {
      icon: 'show_all',
      title: 'Reset scatterplot view',
      onClick: () => zoomToSelected(false),
    },
    ...(brushAction.value != null ?
      [
        {
          icon: 'add_to_graph_editor',
          title: 'Create component of selected points',
          // Also with nothing to bound the filter by: an empty selection, or date-times in more
          // than one zone.
          disabled: () => !createNewFilterNodeEnabled.value || filterBounds.value == null,
          onClick: createNewFilterNode,
        } satisfies ToolbarItem,
      ]
    : []),
    ...(canChooseX.value ? [createXSelectionButton()] : []),
    ...(data.value.is_multi_series ? [createYSelectionButton()] : []),
    ...plainActionToolbar(vizActions.value, config.createNodes),
  ])
}

config.setToolbar(useScatterplotVizToolbar())
</script>

<template>
  <div v-if="errorMessage" class="WarningsScatterplotVisualization">
    {{ errorMessage }}
  </div>
  <div v-else ref="containerNode" class="ScatterplotVisualization">
    <svg :width="width" :height="height">
      <g ref="legendNode"></g>
      <g :transform="`translate(${margin.left}, ${margin.top})`">
        <defs>
          <clipPath id="clip">
            <rect :width="boxWidth" :height="boxHeight"></rect>
          </clipPath>
        </defs>
        <g ref="xAxisNode" class="axis-x" :transform="`translate(0, ${boxHeight})`"></g>
        <g ref="yAxisNode" class="axis-y"></g>
        <text
          v-if="data.axis.x.label"
          class="label label-x"
          text-anchor="end"
          :x="xLabelLeft"
          :y="xLabelTop"
          v-text="data.axis.x.label"
        ></text>
        <text
          ref="yLabelNode"
          class="label label-y"
          text-anchor="end"
          :x="yLabelLeft"
          :y="yLabelTop"
          v-text="yLabelText"
        ></text>
        <g ref="zoomNode" class="zoom">
          <!-- Takes the wheel and the mouse between the points. Behind them, or they could not be
               clicked. The brush covers all only while selection is enabled. -->
          <rect class="background" :width="boxWidth" :height="boxHeight"></rect>
          <g ref="pointsNode" clip-path="url(#clip)"></g>
          <g ref="brushNode" class="brush" fill="none"></g>
        </g>
      </g>
    </svg>
  </div>
</template>

<style scoped>
.ScatterplotVisualization {
  user-select: none;
  display: flex;
  flex-direction: column;

  &:deep(path.scatterPoint) {
    fill: var(--color);
    stroke: transparent;
    stroke-width: 5px;
    transition: stroke 200ms;
    &:hover {
      stroke: color-mix(in srgb, var(--color) 50%, transparent 50%);
    }
  }
}

.WarningsScatterplotVisualization {
  padding: 18px;
}

.ScatterplotVisualization .background {
  fill: none;
  pointer-events: all;
}

.ScatterplotVisualization .selection {
  rx: 4px;
  stroke: transparent;
}

.label-y {
  transform: rotate(-90deg);
}
</style>
