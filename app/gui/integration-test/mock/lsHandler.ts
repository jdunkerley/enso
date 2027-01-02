/// <reference types="wicg-file-system-access" />

import {
  RESOLVE_CALL,
  WIDGET_QUERY_MODULE,
} from '@/components/GraphEditor/widgets/WidgetFunction/consts'
import * as Ast from '@/util/ast/abstract'
import type { QualifiedName } from '@/util/qualifiedName'
import { YjsChannel } from 'ydoc-channel'
import { ErrorCode } from 'ydoc-shared/languageServer'
import type {
  CallSampleEntry,
  ContextId,
  ExpressionId,
  ExpressionUpdate,
  FileAttributes,
  LibraryComponentGroup,
  LibraryLoadFailure,
  Path,
  UTCDateTime,
  Uuid,
  response,
} from 'ydoc-shared/languageServerTypes'
import type { SuggestionEntry } from 'ydoc-shared/languageServerTypes/suggestions'
import {
  VIS_SLOT_FIELDS,
  Visualizations,
  type VisRequestPreprocessor,
} from 'ydoc-shared/visualizations'
import {
  YDOC_CONTROL_CHANNEL,
  encodeControlMessage,
  parseControlMessage,
} from 'ydoc-shared/ydocControl'
import {
  DistributedProject,
  VISUALIZATIONS_SUBDOC_KEY,
  type VisualizationMetadata,
} from 'ydoc-shared/yjsModel'
import { Doc, Map as YMap } from 'yjs'
import mockDb from './data/mockSuggestions.json' with { type: 'json' }
import { mockDataWSHandler } from './dataServer'
import { matrixView } from './tableView'

const mockProjectId = crypto.randomUUID() as Uuid
const standardBase = 'Standard.Base' as QualifiedName

function placeholderGroups(): LibraryComponentGroup[] {
  return [
    { color: '#4D9A29', name: 'File', library: standardBase, exports: [] },
    { color: '#B37923', name: 'Web', library: standardBase, exports: [] },
    { color: '#9735B9', name: 'DateTime', library: standardBase, exports: [] },
    { color: '#4D9A29', name: 'Metadata', library: standardBase, exports: [] },
    { color: '#B37923', name: 'Constants', library: standardBase, exports: [] },
    { color: '#9735B9', name: 'Conversions', library: standardBase, exports: [] },
  ]
}

const mainFile = `\
## Module documentation
from Standard.Base import all

## A User Defined Function
func1 arg1 =
    f2 = Main.func2 arg
    result = f2 - 5
    result

func2 a =
    r = 42 + a
    r

## The main method

   Here we test images:

   ![Image](/images/image.png)
   ![Image](../images/image.png)
   ![Image](</images/image.png>)
   
   This is a video:

   ![Video](<https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ>)

   Here is a link: <https://example.com>

   [A reference to another project](enso://Users/user%20name/MockProject)

   Nested lists:
    - List element
      - Nested list element
        - Very nested list element
    - Outer list element
main =
    five = 5
    ten = 10
    twenty = 20
    sum = five + ten + twenty
    prod = sum * 3
    ## This node can be entered
    final = Main.func1 prod
    list = []
    text = 'test'
    
    # Widget tests
    data = Data.read
    filtered = data.filter
    aggregated = data.aggregate
    autoscoped = data.aggregate [..Group_By]
    selected = data.select_columns
    table = data.set (expr "")

# To test for regressions in #12476, this line is really long and we test that the code editor doesn't resize to fit it. This line is really really long. This line is really REALLY long.
`

let mainFileOverride: string | undefined
let mockPublicTypes: { name: string; library: string }[] = []
let mockLoadFailures: LibraryLoadFailure[] = []
let mockEditionCheck: response.CheckEditionSwitch | undefined
/** The editions `editions/setParentEdition` was asked to set, in order. */
export const mockParentEditionsSet: string[] = []
/** How often `library/listLoadFailures` was asked: once by each project store that connects. */
export const mockLoadFailureListings = { count: 0 }

/** Serve `code` as the mock project's `Main.enso` until {@link restoreMockMainFile}. */
export function setMockMainFile(code: string) {
  mainFileOverride = code
}

/** Answer `library/listPublicTypes` with `types` until {@link restoreMockMainFile}. */
export function setMockPublicTypes(types: { name: string; library: string }[]) {
  mockPublicTypes = types
}

/**
 * Answer `library/listLoadFailures` with `failures`, and `editions/checkSwitch` with `check`, until
 * {@link restoreMockMainFile}.
 */
export function setMockLibraryLoadFailures(
  failures: LibraryLoadFailure[],
  check?: response.CheckEditionSwitch,
) {
  mockLoadFailures = failures
  mockEditionCheck = check
}

/**
 * The nodes whose function frame is saved open in the mock project, as `binding`, and the call
 * the frame has selected: a project reopened with frames open. The mock reads no metadata from the
 * file, so the open state is set on the node after the code is read.
 */
let mockOpenFrames: {
  binding: string
  call: number
  /** The size the user gave the frame, as a saved project has it. */
  size?: { width: number; height: number }
  /** A visible visualization of the host, as a saved project has it. */
  visualization?: { width: number; height: number }
}[] = []

/** Have the frames of the nodes `frames` open when the mock project loads, until restored. */
export function setMockOpenFrames(frames: typeof mockOpenFrames) {
  mockOpenFrames = frames
}

function applyMockOpenFrames(mod: Ast.MutableModule) {
  const root = mod.root()
  if (!root) return
  for (const { binding, call, size, visualization } of mockOpenFrames) {
    let expression: Ast.AstId | undefined
    Ast.visitRecursive(root, (ast) => {
      if (ast instanceof Ast.Assignment && ast.pattern.code() === binding)
        expression = ast.expression.id
    })
    if (expression) {
      const metadata = mod.get(expression).mutableNodeMetadata()
      metadata.set('frame', { open: true })
      metadata.set('frameCall', call)
      if (size) metadata.set('frameSize', size)
      if (visualization)
        metadata.set('visualization', { identifier: null, visible: true, ...visualization })
    }
  }
}

/**
 * What the project's metadata holds for the nodes of the mock project, as `binding`: where a node
 * is, whether its arguments are in rows, the height the user gave it, which of its nested calls
 * (by their code) are open, and the sizes it had. As with {@link setMockOpenFrames}, it is set once the code is read.
 */
let mockNodeStates: MockNodeState[] = []
export interface MockNodeState {
  binding: string
  /** For a line of a function frame, its place in the frame, marked as one. */
  position?: { x: number; y: number; inFrame?: true; home?: true }
  visualization?: VisualizationMetadata
  argumentRows?: boolean
  height?: number
  /** The width given by the user. */
  width?: number
  /** "Collapse Component": a long text in it is cut. */
  isCollapsed?: boolean
  openCalls?: string[]
  sizes?: Pick<Ast.CachedAppearance, 'bareSize' | 'openSize'>
}

/** Give the nodes of the mock project this saved state when it loads, until restored. */
export function setMockNodeStates(states: MockNodeState[]) {
  mockNodeStates = states
}

function applyMockNodeStates(mod: Ast.MutableModule) {
  const root = mod.root()
  if (!root) return
  const byBinding = new Map(mockNodeStates.map((state) => [state.binding, state]))
  const lines: [Ast.AstId, MockNodeState][] = []
  Ast.visitRecursive(root, (ast) => {
    const state = ast instanceof Ast.Assignment ? byBinding.get(ast.pattern.code()) : undefined
    if (state && ast instanceof Ast.Assignment) lines.push([ast.expression.id, state])
  })
  for (const [id, state] of lines) {
    const { position, visualization, argumentRows, height, width, isCollapsed, openCalls, sizes } =
      state
    const expression = mod.get(id)
    const metadata = expression.mutableNodeMetadata()
    if (visualization) metadata.set('visualization', visualization)
    if (position)
      metadata.set('position', {
        ...position,
        ...(height ? { h: height } : {}),
        ...(width ? { w: width } : {}),
      })
    if (argumentRows) metadata.set('argumentRows', true)
    if (isCollapsed) metadata.set('displayMode', 'collapsed')
    if (sizes) metadata.set('cachedAppearance', sizes)
    Ast.visitRecursive(expression, (ast) => {
      if (openCalls?.includes(ast.code()) && ast instanceof Ast.App)
        mod.get(ast.id).setWidgetMetadata('ArgumentRows', { open: true })
    })
  }
}

/** Serve the standard mock `Main.enso`, no declared types and no load failures again. */
export function restoreMockMainFile() {
  mainFileOverride = undefined
  mockOpenFrames = []
  mockNodeStates = []
  mockPublicTypes = []
  mockLoadFailures = []
  mockEditionCheck = undefined
  mockParentEditionsSet.length = 0
  mockLoadFailureListings.count = 0
}

const fileTree = {
  src: {
    get 'Main.enso'() {
      return mainFileOverride ?? mainFile
    },
  },
  images: {
    get 'image.png'() {
      return new Uint16Array([
        20617, 18254, 2573, 2586, 0, 3328, 18505, 21060, 0, 768, 0, 768, 772, 0, 41984, 43014, 140,
        0, 20501, 21580, 65093, 13106, 11262, 64043, 27756, 24571, 64863, 14906, 12030, 65070,
        10023, 29424, 11222, 0, 4352, 17481, 21569, 55048, 28771, 24661, 4960, 24672, 52, 768, 161,
        21933, 29603, 124, 0, 18688, 20037, 44612, 24642, 130,
      ]).buffer
    },
  },
}

/**
 * A library with visualizations of its own, loaded in the mock project: `files` are the `.vue`
 * sources in its `visualizations/` folder, by file name.
 */
export interface MockLibraryVisualizations {
  namespace: string
  name: string
  files: Record<string, string>
}
const mockLibraryRootId = '00000000-0000-0000-0000-00000000002a' as Uuid
let mockLibrary: MockLibraryVisualizations | undefined

/** Serve a library's visualizations from the next load on, until restored. */
export function setMockLibraryVisualizations(library: MockLibraryVisualizations) {
  mockLibrary = library
}

/** The entries of the mock library's folder at `segments`; undefined for no such folder. */
function mockLibraryList(segments: readonly string[]) {
  const entry = (type: 'File' | 'Directory', name: string) => ({
    type,
    name,
    path: { rootId: mockLibraryRootId, segments: [...segments, name] },
  })
  if (!mockLibrary) return
  if (segments.length === 0) return [entry('Directory', 'visualizations')]
  if (segments.join('/') !== 'visualizations') return
  return Object.keys(mockLibrary.files).map((file) => entry('File', file))
}

/** The names written to `images/` through the data connection, until {@link restoreMockImages}. */
const writtenImages = new Set<string>()

/** The names of the mock project's files in `images/`, those written by the GUI included. */
export function mockImageNames(): string[] {
  return Object.keys(fileTree.images)
}

/** Forget the images the GUI wrote: `images/` has only the mock's own again. */
export function restoreMockImages() {
  const images: FileTree = fileTree.images
  for (const name of writtenImages) delete images[name]
  writtenImages.clear()
}

/**
 * Takes a file the GUI writes, as the documentation editor's upload and `store_image` write one:
 * only a new file directly in `images/`. Anything else stays refused (the mock is read-only).
 */
function writeMockFile(segments: string[], contents: Uint8Array): boolean {
  const [folder, name, ...rest] = segments
  if (folder !== 'images' || name == null || rest.length > 0) return false
  const images: FileTree = fileTree.images
  if (name in images) return false
  images[name] = contents.slice().buffer
  writtenImages.add(name)
  return true
}

/** The attributes `file/info` answers for the entry at `segments`; undefined when there is none. */
function mockFileInfo(rootId: Uuid, segments: readonly string[]): FileAttributes | undefined {
  let entry: FileTree | string | ArrayBuffer | undefined = fileTree
  for (const segment of segments) {
    if (entry == null || typeof entry === 'string' || entry instanceof ArrayBuffer) return
    entry = entry[segment]
  }
  if (entry == null) return
  const name = segments.at(-1) ?? ''
  const parent = { rootId, segments: segments.slice(0, -1) }
  const isFile = typeof entry === 'string' || entry instanceof ArrayBuffer
  const time = new Date(0).toISOString() as UTCDateTime
  return {
    creationTime: time,
    lastAccessTime: time,
    lastModifiedTime: time,
    kind: isFile ? { type: 'File', name, path: parent } : { type: 'Directory', name, path: parent },
    byteSize:
      typeof entry === 'string' ? entry.length
      : entry instanceof ArrayBuffer ? entry.byteLength
      : 0,
  }
}

const encoder = new TextEncoder()
const encodeJSON = (data: unknown) => encoder.encode(JSON.stringify(data))

const scatterplotJson = (params: string[]) =>
  encodeJSON({
    visualizedExpr: params[0],
    axis: {
      x: { label: 'x-axis label', scale: 'linear' },
      y: { label: 'y-axis label', scale: 'logarithmic' },
    },
    points: { labels: 'visible' },
    data: [
      { x: 0.1, y: 0.7, label: 'foo', color: '#FF0000', shape: 'circle', size: 0.2 },
      { x: 0.4, y: 0.2, label: 'baz', color: '#0000FF', shape: 'square', size: 0.3 },
    ],
    // What `Scatter_Plot` sends for a table: a point's row and the brush's filter.
    actions: [
      {
        id: 'open_row',
        label: 'Get Row',
        icon: 'select_row',
        kind: 'chain',
        template: 'get_row {{#index}}',
      },
      {
        id: 'brush_filter',
        label: 'Filter To Selection',
        icon: '',
        kind: 'chain',
        template: 'filter {{@column}} (..Between {{#min}} {{#max}})',
      },
    ],
  })

/** The 150 items of the mocked tree's `items` branch. */
const treeItems = Array.from({ length: 150 }, (_, i) => ({
  key: i,
  kind: 'leaf',
  value: i,
  expr: `.at ${i}`,
}))

/** `Tree.prepare`: `visualizedExpr` echoes the expression it was applied to, as the JSON mock does. */
const treePrepare = (params: string[]) =>
  encodeJSON({
    root: { kind: 'object', size: 4, label: '{4 keys}' },
    children: {
      start: 0,
      size: 4,
      entries: [
        { key: 'visualizedExpr', kind: 'leaf', value: params[0] ?? 'node', expr: null },
        { key: 'items', kind: 'array', size: 150, label: '[150 items]', expr: ".get 'items'" },
        { key: 'nested', kind: 'object', size: 1, label: '{1 key}', expr: ".get 'nested'" },
        { key: 'broken', kind: 'object', size: 1, label: '{1 key}', expr: ".get 'broken'" },
      ],
    },
  })

/** How many times the `broken` branch was asked for: its first page fails, a retry succeeds. */
let brokenPageRequests = 0

/** `Tree.children _ (path) start count <| node`: its arguments are `[node, path, start, count]`. */
const treeChildren = (params: string[]) => {
  const path = JSON.parse((params[1] ?? '[]').replaceAll("'", '"')) as (string | number)[]
  const start = Number(params[2])
  const count = Number(params[3])
  if (path.length === 1 && path[0] === 'items')
    return encodeJSON({ start, size: 150, entries: treeItems.slice(start, start + count) })
  if (path.length === 1 && path[0] === 'nested')
    return encodeJSON({
      start,
      size: 1,
      entries: [{ key: 'deep', kind: 'leaf', value: true, expr: ".get 'deep'" }].slice(
        start,
        start + count,
      ),
    })
  if (path.length === 1 && path[0] === 'broken' && brokenPageRequests++ > 0)
    return encodeJSON({
      start,
      size: 1,
      entries: [{ key: 'recovered', kind: 'leaf', value: true, expr: ".get 'recovered'" }],
    })
  return encodeJSON({ error: 'boom' })
}

const mockVizPreprocessors: Record<string, Uint8Array | ((params: string[]) => Uint8Array | null)> =
  {
    // JSON
    'Standard.Visualization.Preprocessor.default_preprocessor': scatterplotJson,
    'Standard.Visualization.Tree.prepare': treePrepare,
    'Standard.Visualization.Tree.children': treeChildren,
    'Standard.Visualization.Scatter_Plot.process_to_json_text': scatterplotJson,
    'Standard.Visualization.SQL.Visualization.prepare_visualization': encodeJSON({
      dialect: 'sql',
      code: `SELECT * FROM \`foo\` WHERE \`a\` = ? AND b LIKE ?;`,
      interpolations: [
        // eslint-disable-next-line camelcase
        { enso_type: 'Data.Numbers.Number', value: '123' },
        // eslint-disable-next-line camelcase
        { enso_type: 'Builtins.Main.Text', value: "a'bcd" },
      ],
    }),
    'Standard.Visualization.Geo_Map.process_to_json_text': encodeJSON({
      layers: [
        {
          type: 'Scatterplot_Layer',
          data: [
            {
              latitude: 37.8,
              longitude: -122.45,
              color: [255, 0, 0],
              radius: 100,
              label: 'an example label',
            },
          ],
        },
      ],
    }),
    'Standard.Visualization.Table.Visualization.prepare_visualization': encodeJSON(
      matrixView(
        Array.from({ length: 10 }, (_, i) => Array.from({ length: 5 }, (_, j) => `${i},${j}`)),
      ),
    ),
    'Standard.Visualization.Warnings.process_to_json_text': encodeJSON({
      warnings: ['warning 1', "warning 2!!&<>;'\x22"],
      actions: [
        {
          id: 'remove_warnings',
          label: 'Remove Warnings',
          icon: 'not_exclamation',
          kind: 'chain',
          template: 'remove_warnings',
        },
      ],
    }),
    // The following visualizations do not have unique transformation methods, and as such are only kept
    // for posterity.
    Image: encodeJSON({
      mediaType: 'image/svg+xml',
      base64: `PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSI0MCIgaGVpZ2h0PSI0\
MCI+PGcgY2xpcC1wYXRoPSJ1cmwoI2EpIj48cGF0aCBkPSJNMjAuMDUgMEEyMCAyMCAwIDAgMCAwIDIwLjA1IDIwLjA2IDIwLjA\
2IDAgMSAwIDIwLjA1IDBabTAgMzYuMDVjLTguOTMgMC0xNi4xLTcuMTctMTYuMS0xNi4xIDAtOC45NCA3LjE3LTE2LjEgMTYuMS\
0xNi4xIDguOTQgMCAxNi4xIDcuMTYgMTYuMSAxNi4xYTE2LjE4IDE2LjE4IDAgMCAxLTE2LjEgMTYuMVoiLz48cGF0aCBkPSJNM\
jcuMTIgMTcuNzdhNC42OCA0LjY4IDAgMCAxIDIuMzkgNS45MiAxMC4yMiAxMC4yMiAwIDAgMS05LjU2IDYuODZBMTAuMiAxMC4y\
IDAgMCAxIDkuNzcgMjAuMzZzMS41NSAyLjA4IDQuNTcgMi4wOGMzLjAxIDAgNC4zNi0xLjE0IDUuNi0yLjA4IDEuMjUtLjkzIDI\
uMDktMyA1LjItMyAuNzMgMCAxLjQ2LjIgMS45OC40WiIvPjwvZz48ZGVmcz48Y2xpcFBhdGggaWQ9ImEiPjxwYXRoIGZpbGw9Ii\
NmZmYiIGQ9Ik0wIDBoNDB2NDBIMHoiLz48L2NsaXBQYXRoPjwvZGVmcz48L3N2Zz4=`,
    }),
    'Standard.Visualization.Table.Visualization.column_names_json': encodeJSON([
      'Column A',
      'Column B',
    ]),
  }

/* eslint-disable camelcase */
/** A reference to a single-column picker over the subject's columns. */
const COLUMN_PICKER = {
  type: 'Widget',
  constructor: 'Column_Name',
  kinds: [],
  from: null,
  expression: false,
  reference: false,
  extra: [],
  columns_first: false,
}
/* eslint-enable camelcase */

const initialMockWidgetConfigurations: Map<string, Uint8Array> = new Map([
  [
    '.read',
    encodeJSON([
      [
        'path',
        {
          type: 'Widget',
          constructor: 'Single_Choice',
          values: [
            {
              type: 'Choice',
              constructor: 'Option',
              value: '"File 1"',
              label: 'File 1',
              parameters: [],
            },
            {
              type: 'Choice',
              constructor: 'Option',
              value: '"File 2"',
              label: 'File 2',
              parameters: [],
            },
          ],
        },
      ],
    ]),
  ],
  [
    '.select_columns',
    // The engine sends a reference to the column picker and the subject's columns once; the GUI
    // expands the reference into the choices.
    encodeJSON({
      arguments: [
        [
          'columns',
          {
            widget: {
              type: 'Widget',
              constructor: 'Column_Names',
              /* eslint-disable camelcase */
              kinds: [],
              from: null,
              regex: false,
              by_type: false,
              /* eslint-enable camelcase */
            },
          },
        ],
      ],
      columns: {
        '': {
          names: ['Column A', 'Column B'],
          kinds: ['Textual', 'Textual'],
          // eslint-disable-next-line camelcase
          type_names: ['Char', 'Char'],
        },
      },
    }),
  ],
  [
    '.aggregate',
    encodeJSON({
      arguments: [
        [
          'columns',
          {
            widget: {
              type: 'Widget',
              constructor: 'Vector_Editor',
              /* eslint-disable camelcase */
              item_default: 'Aggregate_Column.Group_By',
              item_editor: {
                type: 'Widget',
                constructor: 'Single_Choice',
                values: [
                  {
                    type: 'Choice',
                    constructor: 'Option',
                    value: 'Standard.Table.Aggregate_Column.Aggregate_Column.Group_By',
                    label: null,
                    parameters: [['column', COLUMN_PICKER]],
                  },
                  {
                    type: 'Choice',
                    constructor: 'Option',
                    value: 'Standard.Table.Aggregate_Column.Aggregate_Column.Count',
                    label: null,
                    parameters: [],
                  },
                  {
                    type: 'Choice',
                    constructor: 'Option',
                    value: 'Standard.Table.Aggregate_Column.Aggregate_Column.Count_Distinct',
                    label: null,
                    parameters: [['columns', COLUMN_PICKER]],
                  },
                ],
              },
              /* eslint-enable camelcase */
            },
          },
        ],
      ],
      columns: {
        '': {
          names: ['column 1', 'column 2'],
          kinds: ['Textual', 'Textual'],
          // eslint-disable-next-line camelcase
          type_names: ['Char', 'Char'],
        },
      },
    }),
  ],
  [
    '.expr',
    encodeJSON([
      [
        'expression',
        {
          type: 'Widget',
          constructor: 'Text_Input',
          syntax: 'enso-table-expression',
        },
      ],
    ]),
  ],
])

let mockWidgetConfigurations: Map<string, Uint8Array> = new Map(initialMockWidgetConfigurations)

const typeBase = 'Standard.Base.Data'
/* eslint-disable camelcase */
const fileBrowse = {
  constructor: 'File_Browse',
  existing_only: true,
  action: 'Open',
  // The engine's default is `All Files`; no test reads the filters yet.
  file_types: [],
}
/**
 * The answers of `Widget_Query.resolve_type`, by the qualified type name: the default widget of
 * each type with a `Widget.from` conversion in `mockSuggestions.json`.
 */
const initialMockTypeDefaults: Record<string, unknown> = {
  [`${typeBase}.Boolean.Boolean`]: { widget: { constructor: 'Boolean_Input' } },
  [`${typeBase}.Numbers.Integer`]: { widget: { constructor: 'Numeric_Input' } },
  [`${typeBase}.Numbers.Float`]: { widget: { constructor: 'Numeric_Input' } },
  [`${typeBase}.Numbers.Number`]: { widget: { constructor: 'Numeric_Input' } },
  [`${typeBase}.Text.Text`]: { widget: { constructor: 'Text_Input' } },
  [`${typeBase}.Time.Date.Date`]: { widget: { constructor: 'Date_Input' } },
  [`${typeBase}.Time.Date_Time.Date_Time`]: { widget: { constructor: 'Date_Time_Input' } },
  [`${typeBase}.Time.Time_Of_Day.Time_Of_Day`]: { widget: { constructor: 'Time_Input' } },
  'Standard.Base.System.File.File': { widget: fileBrowse },
  'Standard.Base.System.File.Generic.Writable_File.Writable_File': {
    widget: { ...fileBrowse, existing_only: false, action: 'Save' },
  },
  'Standard.Base.Enso_Cloud.Enso_Secret.Enso_Secret': { widget: { constructor: 'Secret_Browse' } },
  [`${typeBase}.Text.Regex.Regex`]: { widget: { constructor: 'Regex_Input' } },
  [`${typeBase}.Locale.Locale`]: {
    widget: {
      constructor: 'Single_Choice',
      values: [
        { constructor: 'Option', value: 'Locale.us', label: 'US', parameters: [] },
        { constructor: 'Option', value: 'Locale.uk', label: 'UK', parameters: [] },
      ],
    },
  },
}

/* eslint-enable camelcase */
let mockTypeDefaults: Map<string, unknown> = new Map(Object.entries(initialMockTypeDefaults))

/** The types `resolve_type` was asked about, in order, since the last reset. */
const typeDefaultQueries: string[] = []
/** How long `resolve_type` takes to answer, standing in for the engine's round trip. */
let typeDefaultDelayMs = 0
/** The request each slot holds a delayed `resolve_type` answer for, so it is asked and counted once. */
const delayedTypeDefaults = new WeakMap<YMap<unknown>, unknown>()

/** Make `resolve_type` answer `delayMs` after it is asked (0, the default, answers at once). */
export function setMockTypeDefaultDelay(delayMs: number) {
  typeDefaultDelayMs = delayMs
}

/** Set the answer `resolve_type` gives for `type` (`{ widget: null }` for none). */
export function updateMockTypeDefault(type: string, answer: unknown) {
  mockTypeDefaults.set(type, answer)
}

/** Test entry point: how many times `resolve_type` was asked about `type`. */
export function typeDefaultQueryCount(type: string): number {
  return typeDefaultQueries.filter((asked) => asked === type).length
}

/**
 * The `resolve_type` answer's bytes for the routing key `resolve_type:<type>`; `{ widget: null }`
 * stands for a type without a default.
 */
function typeDefaultBytes(key: string): Uint8Array | null {
  if (!key.startsWith(RESOLVE_TYPE_KEY)) return null
  return encodeJSON(mockTypeDefaults.get(key.slice(RESOLVE_TYPE_KEY.length)) ?? { widget: null })
}

/** Clear standard widget configurations. Use `updateMockWidgetConfiguration` to set a specific configuration needed for test. */
export function clearMockWidgetConfigurations() {
  mockWidgetConfigurations.clear()
  preprocessorOverrides.clear()
  resetTypeDefaults()
}

/** Restore standard mocks of widget configurations. */
export function restoreMockWidgetConfigurations() {
  mockWidgetConfigurations = new Map(initialMockWidgetConfigurations)
  preprocessorOverrides.clear()
  resetTypeDefaults()
}

function resetTypeDefaults() {
  mockTypeDefaults = new Map(Object.entries(initialMockTypeDefaults))
  typeDefaultQueries.length = 0
  typeDefaultDelayMs = 0
  resetResolverMocks()
}

/**
 * Per-test reset for {@link updateVisualizationData} overrides. Does not
 * touch {@link mockWidgetConfigurations}: some test describes own the widget
 * map via their own `beforeEach`/`afterEach` hooks and must not be stomped on.
 */
export function clearPreprocessorOverrides() {
  visualizationAnswers.clear()
  // `updateVisualizationData` writes its data into the widget map too; undo that as well, or the
  // data leaks into later tests in the same worker (a table test's rows showing up in another).
  for (const key of preprocessorOverrides.keys()) {
    const initial = initialMockWidgetConfigurations.get(key)
    if (initial) mockWidgetConfigurations.set(key, initial)
    else mockWidgetConfigurations.delete(key)
  }
  preprocessorOverrides.clear()
  lastWidgetQueries.clear()
  typeDefaultQueries.length = 0
  resetResolverMocks()
}

/** The execution contexts created on the open pages, each with the channel that notifies it. */
const executionContexts = new Map<
  ContextId,
  (message: { method: string; params: object }) => void
>()

/**
 * Sends `executionComplete` for every execution context, as the engine does when an execution
 * ends. The mock never executes on its own after an edit: a spec that waits for an execution calls
 * this.
 */
export function mockExecutionComplete() {
  for (const [contextId, sendMessage] of executionContexts) {
    try {
      sendMessage({ method: 'executionContext/executionComplete', params: { contextId } })
    } catch {
      executionContexts.delete(contextId)
    }
  }
}

/**
 * Sends two `expressionUpdates` batches to every execution context, as the engine does when it
 * computes the expressions again: `Pending` for each, then a computed value (no type). The mock
 * never evaluates by itself: a spec that waits for an edit's results calls this. (An edit to a node
 * that existed before it settles only on a `Pending` after the edit followed by a value.)
 */
export function mockExpressionValues(expressionIds: readonly string[]) {
  const updatesOf = (type: 'Pending' | 'Value') =>
    expressionIds.map((expressionId) => ({
      expressionId,
      type: [],
      profilingInfo: [],
      fromCache: false,
      payload: { type },
    }))
  for (const [contextId, sendMessage] of executionContexts) {
    try {
      for (const updates of [updatesOf('Pending'), updatesOf('Value')]) {
        sendMessage({
          method: 'executionContext/expressionUpdates',
          params: { contextId, updates },
        })
      }
    } catch {
      executionContexts.delete(contextId)
    }
  }
}

/**
 * Forgets the execution contexts, as an engine that restarted does (or of an earlier test's page):
 * the next request on one is answered with `ContextNotFound`, and the IDE creates it again.
 */
export function clearMockExecutionContexts() {
  executionContexts.clear()
  pushedExecutionContexts.clear()
}

/** The contexts whose stack has had an item pushed: a real engine selects calls only then. */
const pushedExecutionContexts = new Set<ContextId>()

/**
 * The `setCallSamples` requests a strict engine refused, with the reason: no such context, or no
 * stack item pushed yet. A real engine may answer such a request with an error, and the IDE must
 * not send it then.
 */
export const mockCallSampleRefused: { contextId: string; reason: string }[] = []

/** How many calls of every sampled lambda the mock engine reports (`callSamples`). */
let mockCallSampleTotal = 3
/** The `executionContext/setCallSamples` requests received since the last reset, in order. */
export const mockCallSampleRequests: {
  revision: number
  selections: { expressionId: string; call: number }[]
}[] = []

/** The call selected for `expressionId` by the latest request (any lambda when omitted); null if none. */
export function mockCallSampleCall(expressionId?: string): number | null {
  const selections = mockCallSampleRequests.at(-1)?.selections ?? []
  return (
    (expressionId != null ?
      selections.find((selection) => selection.expressionId === expressionId)
    : selections[0]
    )?.call ?? null
  )
}

/** Set how many calls the mock engine reports for every sampled lambda (0: the body never ran). */
export function setMockCallSampleTotal(total: number) {
  mockCallSampleTotal = total
}

/** How many of the calls the mock engine reports failed, the first being call 2. */
let mockCallSampleFailed = 0

/** Set how many of the calls the mock engine reports failed (`failedCalls`; the first is call 2). */
export function setMockCallSampleFailed(failed: number) {
  mockCallSampleFailed = failed
}

/** Whether the mock engine is an older one, answering `setCallSamples` with "method not found". */
let mockCallSamplingUnsupported = false
/** Whether the mock engine's initialization reply lists no `callSamples` feature. */
let mockCallSamplesFeatureMissing = false
/** How long the mock engine takes to answer a selection with its `callSamples`, in ms. */
let mockCallSampleDelayMs = 0

/** Make the mock engine an older one, which does not know `setCallSamples`. */
export function setMockCallSamplingUnsupported(unsupported: boolean) {
  mockCallSamplingUnsupported = unsupported
}

/** Make the mock engine one whose initialization reply lists no features (the request is not sent). */
export function setMockCallSamplesFeatureMissing(missing: boolean) {
  mockCallSamplesFeatureMissing = missing
}

/** Delay the mock engine's answer (`callSamples`) to each selection by `ms`. */
export function setMockCallSampleDelay(ms: number) {
  mockCallSampleDelayMs = ms
}

/** The statuses the mock engine answers for the lambdas it was told of (default: by the total). */
const mockCallSampleStatuses = new Map<string, 'notEvaluated' | 'notFound'>()

/**
 * Make the mock engine answer `notEvaluated` or `notFound` for a lambda (`undefined`: as by
 * default). The program changed: the engine runs it again.
 */
export function setMockCallSampleStatus(
  lambdaId: string,
  status: 'notEvaluated' | 'notFound' | undefined,
) {
  if (status == null) mockCallSampleStatuses.delete(lambdaId)
  else mockCallSampleStatuses.set(lambdaId, status)
  runMockExecutions()
}

/** What the mock engine reports for the body of a sampled lambda's call. */
type MockCallSampleValues = (lambdaId: string, call: number) => ExpressionUpdate[]
type MockCallSampleUnavailable = (
  lambdaId: string,
  call: number,
) => { expressionId: string; reason: 'notExecuted' | 'tailCall' }[]
let mockCallSampleValues: MockCallSampleValues = () => []
let mockCallSampleUnavailable: MockCallSampleUnavailable = () => []

/**
 * Set the values the mock engine sends in the entry of a sampled call (`values`). The program
 * changed: the engine runs it again, and the new values replace the old ones.
 */
export function setMockCallSampleValues(
  values: MockCallSampleValues,
  unavailable: MockCallSampleUnavailable = () => [],
) {
  mockCallSampleValues = values
  mockCallSampleUnavailable = unavailable
  runMockExecutions()
}

/**
 * What the mock engine holds for a context, as the engine does: the set of selections with the
 * revision the client gave it, and the entry stored for each selected lambda (an entry is sent
 * again, with the same `snapshot`, by a run that finds nothing changed).
 */
interface MockCallSampleState {
  revision: number
  selections: { expressionId: string; call: number }[]
  stored: Map<string, { content: string; entry: CallSampleEntry }>
  /** Bumped by a push and a pop: a run that started in an earlier stack stores nothing. */
  epoch: number
}
const mockCallSampleStates = new Map<ContextId, MockCallSampleState>()
let mockCallSampleSnapshot = 0

/** How many executions the mock engine has run (each sends `executionComplete`), for the specs. */
export const mockExecutionCounts = { runs: 0 }

/**
 * An execution of a context, as the engine runs one: the answer to the selections held when it
 * starts (one `callSamples` message, under the revision in force then), then `executionComplete`.
 * It takes `mockCallSampleDelayMs`; a set that changes meanwhile is answered by the next run. Nothing
 * runs for a context with no selections or no stack item.
 */
function runMockExecution(contextId: ContextId) {
  const sendMessage = executionContexts.get(contextId)
  const state = mockCallSampleStates.get(contextId)
  if (!sendMessage || !state || state.selections.length === 0) return
  if (!pushedExecutionContexts.has(contextId)) return
  const { revision, epoch } = state
  const selections = [...state.selections]
  setTimeout(() => {
    try {
      // A run answers the selections it started with, under the revision it started with. What
      // the set no longer holds, or what a pop has cleared since, is not stored nor published: the
      // run that follows the change does that.
      const current = mockCallSampleStates.get(contextId)
      // The mock was reset meanwhile (the next test's): this run belongs to no context any more.
      if (current !== state) return
      const held = current === state && state.epoch === epoch ? state.selections : []
      const stillHeld = (selection: { expressionId: string; call: number }) =>
        held.some((h) => h.expressionId === selection.expressionId && h.call === selection.call)
      const samples = selections.map(({ expressionId, call }): CallSampleEntry => {
        const totalCalls = mockCallSampleTotal
        const forced = mockCallSampleStatuses.get(expressionId)
        const status: CallSampleEntry['status'] =
          forced ?? (call <= totalCalls ? 'sampled' : 'notReached')
        const counted = forced != null ? 0 : totalCalls
        const failed = forced != null ? 0 : mockCallSampleFailed
        const content = {
          requestedCall: call,
          status,
          totalCalls: counted,
          failedCalls: failed,
          ...(status === 'sampled' ?
            {
              values: mockCallSampleValues(expressionId, call),
              unavailable: mockCallSampleUnavailable(expressionId, call),
            }
          : {}),
        }
        const key = JSON.stringify(content)
        const stored = state.stored.get(expressionId)
        // Nothing changed: the stored entry again, with its snapshot.
        if (stored?.content === key) return stored.entry
        const keep = stillHeld({ expressionId, call })
        const entry = {
          expressionId: expressionId as ExpressionId,
          requestedCall: call,
          status,
          snapshot: ++mockCallSampleSnapshot,
          totalCalls: counted,
          failedCalls: failed,
          ...(failed > 0 ? { firstFailedCall: Math.min(2, counted) } : {}),
          ...(status === 'sampled' ?
            {
              values: content.values,
              unavailable: content.unavailable as NonNullable<CallSampleEntry['unavailable']>,
            }
          : {}),
        } as CallSampleEntry
        if (keep) state.stored.set(expressionId, { content: key, entry })
        return entry
      })
      if (samples.length > 0)
        sendMessage({
          method: 'executionContext/callSamples',
          params: { contextId, revision, samples },
        })
      publishBodyVisualizations()
      mockExecutionCounts.runs++
      sendMessage({ method: 'executionContext/executionComplete', params: { contextId } })
    } catch {
      executionContexts.delete(contextId)
    }
  }, mockCallSampleDelayMs)
}

/**
 * What a visualization of a body expression shows, by the call the stored entry is for (the engine
 * evaluates it from the stored sample, never from a run of its own): the data for the expression,
 * or none. Unset: the usual mock responses.
 */
let mockBodyVisualization: ((call: number, expressionId: string) => unknown) | undefined

/** Set what a visualization of an expression in a sampled call's body shows, by the call. */
export function setMockBodyVisualization(
  data: ((call: number, expressionId: string) => unknown) | undefined,
) {
  mockBodyVisualization = data
}

/** The code of a slot that is a one-shot evaluation (`inFrame`), `undefined` for any other. */
function oneShotCode(slot: YMap<unknown>): string | undefined {
  const expression = (slot.get(VIS_SLOT_FIELDS.request) as VisRequestPreprocessor | undefined)
    ?.expression
  return typeof expression === 'object' && 'inFrame' in expression ? expression.inFrame : undefined
}

/** Whether the slot is a one-shot evaluation (`inFrame`): no live frame holds a stored value for it. */
const isOneShotSlot = (slot: YMap<unknown>) => oneShotCode(slot) != null

/** The call whose stored entry has a value for the expression, if any. */
function storedCallWithValueOf(
  expressionId: string | undefined,
  contextId: string | undefined,
): number | undefined {
  if (expressionId == null || contextId == null) return undefined
  // The context's own store: another context may sample the same lambda at another call.
  const state = mockCallSampleStates.get(contextId as ContextId)
  if (state == null) return undefined
  for (const { entry } of state.stored.values())
    if (entry.status === 'sampled' && entry.values?.some((v) => v.expressionId === expressionId))
      return entry.requestedCall
  return undefined
}

/** Publish the stored values to the visualizations of the expressions they are for. */
function publishBodyVisualizations() {
  if (!mockBodyVisualization) return
  for (const slots of visSlotsMaps) {
    for (const [, slot] of slots.entries()) {
      if (isOneShotSlot(slot)) continue
      const id = slot.get(VIS_SLOT_FIELDS.nodeExternalId) as string | undefined
      const call = storedCallWithValueOf(
        id,
        slot.get(VIS_SLOT_FIELDS.contextId) as string | undefined,
      )
      if (call != null && id != null)
        writeSlotResponse(slot, encodeJSON(mockBodyVisualization(call, id)))
    }
  }
}

/** Run every context again: the program changed (an edit, a recompute, other values). */
function runMockExecutions() {
  for (const contextId of executionContexts.keys()) runMockExecution(contextId)
}

/** Restore the default call sampling (3 calls, answered at once) and forget the requests received. */
export function restoreMockCallSamples() {
  mockCallSampleTotal = 3
  mockCallSampleFailed = 0
  mockCallSamplingUnsupported = false
  mockCallSamplesFeatureMissing = false
  mockCallSampleDelayMs = 0
  mockCallSampleRequests.length = 0
  mockCallSampleRefused.length = 0
  mockCallSampleStatuses.clear()
  mockCallSampleValues = () => []
  mockCallSampleUnavailable = () => []
  mockCallSampleStates.clear()
  mockRequestLog.length = 0
  mockSlotLog.length = 0
  mockBodyVisualization = undefined
  mockExecutionCounts.runs = 0
}

/**
 * Every request the mock language server got since the last reset, in order, by method (the
 * connection's housekeeping included), and every visualization slot the clients attached or
 * detached. A spec that pins what an action sends reads them from its mark.
 */
export const mockRequestLog: string[] = []
export const mockSlotLog: {
  op: 'attach' | 'detach'
  slot: string
  node: string | undefined
  /** The code of a one-shot evaluation, for which the engine always runs the program. */
  inFrame: string | undefined
}[] = []

/**
 * Every update of the main module's document since the mock started, in order: one per transaction
 * a client made, which the ydoc server sends to the engine as one edit. One that changes the code
 * makes the engine run; one of metadata alone (a position) does not.
 */
export const mockModuleUpdateLog: { codeChanged: boolean }[] = []

export const mockLSHandler = async (
  method: string,
  params: object,
  sendMessage: (message: { method: string; params: object }) => void,
  _sendBinary: (data?: ArrayBuffer) => void,
) => {
  mockRequestLog.push(method)
  switch (method) {
    case 'session/initProtocolConnection':
      return {
        contentRoots: [
          { type: 'Project', id: mockProjectId },
          ...(mockLibrary ?
            [
              {
                type: 'Library' as const,
                id: mockLibraryRootId,
                namespace: mockLibrary.namespace,
                name: mockLibrary.name,
                version: '0.0.0-dev',
              },
            ]
          : []),
        ],
        ...(mockCallSamplesFeatureMissing ? {} : { features: ['callSamples'] }),
      } satisfies response.InitProtocolConnection
    case 'executionContext/create': {
      const data_ = params as {
        contextId: ContextId
      }
      executionContexts.set(data_.contextId, sendMessage)
      pushedExecutionContexts.delete(data_.contextId)
      mockCallSampleStates.delete(data_.contextId)
      setTimeout(
        () =>
          sendMessage({
            method: 'executionContext/executionComplete',
            params: { contextId: data_.contextId },
          }),
        100,
      )
      return { contextId: data_.contextId }
    }
    case 'executionContext/setExecutionEnvironment':
      lastExecutionEnvironment = (params as { executionEnvironment?: string }).executionEnvironment
      return {}
    case 'executionContext/setCallSamples': {
      // The engine takes the whole set, and answers it with one `callSamples` message once the run
      // that follows has reached its end, before the execution completes.
      const { contextId, revision, selections } = params as {
        contextId: ContextId
        revision: number
        selections: { expressionId: string; call: number }[]
      }
      mockCallSampleRequests.push({ revision, selections })
      if (mockCallSamplingUnsupported)
        return Promise.reject({ code: -32601, message: 'Method not found' })
      // Strict, as a real engine may be: the context must exist and have its first stack item.
      if (!executionContexts.has(contextId)) {
        mockCallSampleRefused.push({ contextId, reason: 'no such context' })
        return Promise.reject({
          code: ErrorCode.CONTEXT_NOT_FOUND,
          message: `Context ${contextId} not found.`,
        })
      }
      // An invalid set is refused whole, and the previous one stays in force.
      const seen = new Set<string>()
      for (const { expressionId, call } of selections) {
        if (!Number.isInteger(call) || call < 1 || seen.has(expressionId)) {
          mockCallSampleRefused.push({ contextId, reason: 'invalid call sample' })
          return Promise.reject({
            code: ErrorCode.INVALID_CALL_SAMPLE,
            message: `Invalid call sample for ${expressionId}.`,
          })
        }
        seen.add(expressionId)
      }
      // The engine stores the set (it needs no stack item for that), forgets what it held for the
      // selections that went or changed, and runs only when one was added or changed.
      const state = mockCallSampleStates.get(contextId) ?? {
        revision,
        selections: [],
        stored: new Map(),
        epoch: 0,
      }
      mockCallSampleStates.set(contextId, state)
      const before = new Map(
        state.selections.map((selection) => [selection.expressionId, selection.call]),
      )
      const now = new Map(selections.map((selection) => [selection.expressionId, selection.call]))
      let added = false
      for (const [id, call] of now) if (before.get(id) !== call) added = true
      for (const id of [...state.stored.keys()])
        if (now.get(id) !== before.get(id) || !now.has(id)) state.stored.delete(id)
      state.revision = revision
      state.selections = selections
      if (added) runMockExecution(contextId)
      return null
    }
    case 'executionContext/push':
    case 'executionContext/pop':
    case 'executionContext/recompute': {
      const { contextId } = params as { contextId?: ContextId }
      if (contextId != null && !executionContexts.has(contextId))
        return Promise.reject({
          code: ErrorCode.CONTEXT_NOT_FOUND,
          message: `Context ${contextId} not found.`,
        })
      if (method === 'executionContext/push' && contextId != null) {
        pushedExecutionContexts.add(contextId)
        const held = mockCallSampleStates.get(contextId)
        held?.stored.clear()
        if (held) held.epoch++
        runMockExecution(contextId)
      }
      if (method === 'executionContext/pop' && contextId != null) {
        // The function changes: what the engine stored for the old one is gone, and the set is
        // answered by the run that follows.
        const held = mockCallSampleStates.get(contextId)
        held?.stored.clear()
        if (held) held.epoch++
        runMockExecution(contextId)
      }
      if (method === 'executionContext/recompute' && contextId != null) runMockExecution(contextId)
      return {}
    }
    case 'search/getSuggestionsDatabase':
      return {
        entries: mockDb.map((suggestion, id) => ({
          id,
          suggestion: suggestion as SuggestionEntry,
        })),
        currentVersion: 1,
      } satisfies response.GetSuggestionsDatabase
    case 'runtime/getComponentGroups':
      return { componentGroups: placeholderGroups() } satisfies response.GetComponentGroups
    case 'library/listPublicTypes':
      return { publicTypes: mockPublicTypes } satisfies response.ListLibraryPublicTypes
    case 'library/listLoadFailures':
      mockLoadFailureListings.count += 1
      return { failures: mockLoadFailures } satisfies response.ListLibraryLoadFailures
    case 'editions/checkSwitch':
      return (mockEditionCheck ?? {
        current: null,
        target: 'mock-edition',
        resolves: true,
        changes: [],
        stillMissing: [],
      }) satisfies response.CheckEditionSwitch
    case 'editions/setParentEdition':
      mockParentEditionsSet.push(String((params as { newEditionName?: unknown }).newEditionName))
      return { needsRestart: true } satisfies response.SetParentEdition
    case 'capability/acquire':
      return {}
    case 'file/info': {
      const data_ = params as { path: Path }
      const attributes =
        data_.path?.rootId === mockProjectId ?
          mockFileInfo(data_.path.rootId, data_.path.segments)
        : undefined
      if (!attributes)
        return Promise.reject({
          code: ErrorCode.FILE_NOT_FOUND,
          message: `'/${data_.path?.segments.join('/')}' not found.`,
        })
      return { attributes } satisfies response.FileInfo
    }
    case 'file/list': {
      const data_ = params as { path: Path }
      if (!data_.path) return Promise.reject(`'path' parameter missing in '${method}'`)
      if (data_.path.rootId === mockLibraryRootId) {
        const paths = mockLibraryList(data_.path.segments)
        return paths ?
            ({ paths } satisfies response.FileList)
          : Promise.reject({ code: ErrorCode.FILE_NOT_FOUND, message: 'No such folder.' })
      }
      if (data_.path.rootId !== mockProjectId)
        return Promise.reject(
          `Only the project's 'rootId' is supported, got '${data_.path.rootId}'`,
        )
      let child: FileTree | string | ArrayBuffer | undefined = fileTree
      if (child) {
        for (const segment of data_.path.segments) {
          child = child?.[segment]
          if (!child || typeof child === 'string' || child instanceof ArrayBuffer) break
        }
      }
      if (!child)
        return Promise.reject({
          code: ErrorCode.FILE_NOT_FOUND,
          message: `Folder '/${data_.path.segments.join('/')}' not found.`,
        })
      if (typeof child === 'string' || child instanceof ArrayBuffer)
        return Promise.reject({
          code: ErrorCode.NOT_DIRECTORY,
          message: `File '/${data_.path.segments.join('/')}' is not a folder.`,
        })
      return {
        paths: Object.entries(child).map(([name, entry]) => ({
          type: typeof entry === 'string' || entry instanceof ArrayBuffer ? 'File' : 'Directory',
          name,
          path: { rootId: data_.path.rootId, segments: [...data_.path.segments, name] },
        })),
      } satisfies response.FileList
    }
    default:
      return Promise.reject(`Method '${method}' not mocked`)
  }
}

/**
 * Test-only overrides for mock preprocessor responses. A test pushes updated
 * data via {@link updateVisualizationData}; on receipt the mock ydoc provider
 * rewrites every matching ready/pending slot in the vis subdoc so the client
 * observes the new bytes through its normal reactive path.
 */
const preprocessorOverrides = new Map<string, Uint8Array>()

/**
 * `MODULE_CALL` of `@/util/moduleCall`, which this file cannot import: it pulls `@/util/ast` into
 * `tsconfig.node.json`'s closed file set. `util/__tests__/moduleCall.test.ts` checks the two agree.
 */
const MODULE_CALL = 'Standard.Base.Meta.call_module_method'

/** The text of an Enso text literal's code, or `undefined`. */
function textOf(code: string | undefined): string | undefined {
  const ast = code != null ? Ast.parseExpression(code) : undefined
  return ast instanceof Ast.TextLiteral ? ast.rawTextContent : undefined
}

/** `call_module_method '<module>' '<method>' [args…] <value>`: its parts, with the value first. */
function moduleCallParts(
  inFrame: string,
): { module: string; method: string; args: string[] } | undefined {
  const exprAst = Ast.parseExpression(inFrame)
  if (!exprAst) return undefined
  const { func, args } = Ast.analyzeAppLike(exprAst)
  if (func.code() !== MODULE_CALL) return undefined
  const module = textOf(args[0]?.code())
  const method = textOf(args[1]?.code())
  const vector = args[2]
  if (module == null || method == null || !(vector instanceof Ast.Vector)) return undefined
  const value = args[3]?.code() ?? '_'
  return { module, method, args: [value, ...[...vector.values()].map((v) => v.code())] }
}

const RESOLVE_TYPE = 'resolve_type'
const RESOLVE_TYPE_KEY = 'resolve_type:'

const lastWidgetQueries = new Map<string, string[]>()
/** Test entry point: the arguments of the last widget query for `.name` (after the subject). */
export function lastWidgetQueryArguments(method: string): string[] | undefined {
  return lastWidgetQueries.get(method)
}

/** The widget query's key, `.name`, from `resolve_call`'s arguments after the subject. */
function widgetQueryKey(args: readonly string[]): string | null {
  const name = textOf(args[2])
  if (name == null) return null
  lastWidgetQueries.set(`.${name}`, [...args])
  return `.${name}`
}

// --- Resolvers (widgets PR 6b): answers that depend on what the query sends ---

/** What a node's `resolve_call` query sent, after the subject. */
export interface MockWidgetQuery {
  argumentNames: string[]
  uuids: Record<string, string>
  search: string
  typeDefaults: Record<string, string>
  revision: string
}

interface ResolverMock {
  answer: (query: MockWidgetQuery) => unknown
  delayMs: number
}

/** Answers of widget queries computed from the query, by the called method's `.name`. */
const resolverMocks = new Map<string, ResolverMock>()
/** Every widget query the GUI sent (a new request in a slot), in order, since the last reset. */
const widgetQueryLog: { method: string; query: MockWidgetQuery }[] = []
/** The request each slot was last seen with, so a query is logged and answered once. */
const seenWidgetRequests = new WeakMap<YMap<unknown>, unknown>()

/**
 * Answer the widget queries of `.name` with `answer(query)`, `delayMs` after each is sent. The
 * answer echoes the query's `search` and `revision`, as the engine does.
 */
export function setMockResolverAnswer(
  method: string,
  answer: (query: MockWidgetQuery) => unknown,
  delayMs = 0,
) {
  resolverMocks.set(method, { answer, delayMs })
}

/** Test entry point: how many widget queries of `.name` the GUI sent. */
export function widgetQueryCount(method: string): number {
  return widgetQueryLog.filter((entry) => entry.method === method).length
}

/** Test entry point: the widget queries of `.name` the GUI sent, in order. */
export function widgetQueriesOf(method: string): MockWidgetQuery[] {
  return widgetQueryLog.filter((entry) => entry.method === method).map((entry) => entry.query)
}

function resetResolverMocks() {
  resolverMocks.clear()
  widgetQueryLog.length = 0
}

/** `resolve_call`'s arguments after the subject, read back. */
function parseWidgetQuery(args: readonly string[]): MockWidgetQuery {
  const vector = args[3] != null ? Ast.parseExpression(args[3]) : undefined
  const argumentNames =
    vector instanceof Ast.Vector ?
      [...vector.values()].flatMap((value) => textOf(value.code()) ?? [])
    : []
  const json = (code: string | undefined) => JSON.parse(textOf(code) ?? '{}')
  return {
    argumentNames,
    uuids: json(args[4]),
    search: textOf(args[6]) ?? '',
    typeDefaults: json(args[7]),
    revision: textOf(args[8]) ?? '',
  }
}

/**
 * Log a new widget query in `slot`, and answer it if its method has a resolver mock. Returns
 * whether the mock took the slot.
 */
function maybeAnswerResolverQuery(
  slot: YMap<unknown>,
  request: VisRequestPreprocessor,
  key: string,
): boolean {
  if (seenWidgetRequests.get(slot) === request) return resolverMocks.has(key)
  seenWidgetRequests.set(slot, request)
  const query = parseWidgetQuery(request.positionalArgumentsExpressions ?? [])
  widgetQueryLog.push({ method: key, query })
  const mock = resolverMocks.get(key)
  if (!mock) return false
  const answer = {
    ...(mock.answer(query) as object),
    ...(query.search ? { search: query.search } : {}),
    ...(query.revision ? { revision: query.revision } : {}),
  }
  const respond = () => {
    // A newer request replaced this one meanwhile: the engine would answer that one instead.
    if (slot.get(VIS_SLOT_FIELDS.request) !== request) return
    writeSlotResponse(slot, encodeJSON(answer))
  }
  if (mock.delayMs > 0) setTimeout(respond, mock.delayMs)
  else respond()
  return true
}

/**
 * Extract the preprocessor identifier from a slot's immutable request, so the mock can route
 * responses by preprocessor name: `Module.method` for a visualization (a method pointer, or an
 * in-frame `call_module_method`), and the called method's `.name` for a widget query
 * (`Widget_Query.resolve_call`, in either form).
 */
function slotPreprocessorKey(request: VisRequestPreprocessor): string | null {
  const expression = request.expression
  if (typeof expression === 'string') return `${request.visualizationModule}.${expression}`
  if ('inFrame' in expression) {
    const call = moduleCallParts(expression.inFrame)
    if (call) {
      // A widget query evaluated directly (the format of a dropped file, #489).
      if (call.module === WIDGET_QUERY_MODULE && call.method === RESOLVE_CALL)
        return widgetQueryKey(call.args.slice(1))
      if (call.module === WIDGET_QUERY_MODULE && call.method === RESOLVE_TYPE) {
        const type = textOf(call.args[0])
        return type == null ? null : `${RESOLVE_TYPE_KEY}${type}`
      }
      return `${call.module}.${call.method}`
    }
    const exprAst = Ast.parseExpression(expression.inFrame)
    if (!exprAst) return null
    const { func } = Ast.analyzeAppLike(exprAst)
    if (!(func instanceof Ast.PropertyAccess && func.lhs)) return null
    return `${func.lhs.code()}.${func.rhs.code()}`
  }
  if (expression.module === WIDGET_QUERY_MODULE && expression.name === RESOLVE_CALL)
    return widgetQueryKey(request.positionalArgumentsExpressions ?? [])
  return `${expression.definedOnType}.${expression.name}`
}

/** The preprocessor's arguments: for an in-frame call, the value first, then the rest. */
function slotPositionalArgs(request: VisRequestPreprocessor): string[] {
  if (typeof request.expression === 'object' && 'inFrame' in request.expression) {
    const call = moduleCallParts(request.expression.inFrame)
    if (call) return call.args
    const exprAst = Ast.parseExpression(request.expression.inFrame)
    if (!exprAst) return []
    return Ast.analyzeAppLike(exprAst).args.map((ast) => ast.code())
  }
  return request.positionalArgumentsExpressions ?? []
}

/** Whether a request is a widget query (either form). */
function isWidgetQuery(request: VisRequestPreprocessor): boolean {
  const expression = request.expression
  if (typeof expression === 'object' && 'inFrame' in expression)
    return expression.inFrame.includes(`'${RESOLVE_CALL}'`)
  return typeof expression === 'object' && expression.name === RESOLVE_CALL
}

/** An old-shape widget configuration (`[[name, widget]]`) as the new answer; anything else as is. */
function asWidgetAnswer(bytes: Uint8Array): Uint8Array {
  const json = JSON.parse(new TextDecoder().decode(bytes))
  if (!Array.isArray(json)) return bytes
  return encodeJSON({ arguments: json.map(([name, widget]) => [name, { widget }]) })
}

/**
 * Look up mock response bytes for a given preprocessor key. The preprocessor
 * space is unified across both visualization queries
 * (`Module.expression`-keyed) and widget queries (keyed by the called
 * method's name, e.g. `.read`), so tests can push responses for either via a
 * single {@link updateVisualizationData} call. Lookup order:
 *
 * 1. Test overrides set through {@link updateVisualizationData}.
 * 2. The widget configuration map, for widget queries.
 * 3. Built-in visualization mocks in {@link mockVizPreprocessors}.
 */
function responseBytesFor(
  preprocessorKey: string,
  positionalArgs: readonly string[],
): Uint8Array | null {
  const override = preprocessorOverrides.get(preprocessorKey)
  if (override) return override
  const typeDefault = typeDefaultBytes(preprocessorKey)
  if (typeDefault) {
    typeDefaultQueries.push(preprocessorKey.slice(RESOLVE_TYPE_KEY.length))
    return typeDefault
  }
  const widget = mockWidgetConfigurations.get(preprocessorKey)
  if (widget) return widget
  const mock = mockVizPreprocessors[preprocessorKey]
  if (mock instanceof Uint8Array) return mock
  if (typeof mock === 'function') return mock(Array.from(positionalArgs))
  return null
}

/**
 * All vis subdoc `slots` maps that the mock currently observes. One entry per
 * live WebSocket connection to the vis subdoc; iterated by
 * {@link updateVisualizationData} so a test's push reaches every connection.
 */
const visSlotsMaps = new Set<YMap<YMap<unknown>>>()

/** Every request for a visualization's data since the mock started, in order. */
const visualizationRequests: VisRequestPreprocessor[] = []

/** Test entry point: how many requests there have been, to count from (see below). */
export const visualizationRequestMark = () => visualizationRequests.length

/**
 * Test entry point: the arguments of each request for `preprocessor` made since `mark`, in order.
 * For a preview the first is the expression.
 */
export function visualizationRequestsSince(mark: number, preprocessor: string): string[][] {
  return visualizationRequests
    .slice(mark)
    .filter((request) => slotPreprocessorKey(request) === preprocessor)
    .map(slotPositionalArgs)
}

/** Test entry point: how many requests for `preprocessor` are waiting for an answer. */
export function pendingVisualizationRequests(preprocessor: string): number {
  let pending = 0
  for (const slots of visSlotsMaps) {
    for (const [, slot] of slots.entries()) {
      const request = slot.get(VIS_SLOT_FIELDS.request) as VisRequestPreprocessor | undefined
      if (!request || slotPreprocessorKey(request) !== preprocessor) continue
      if (slot.get(VIS_SLOT_FIELDS.status) === 'pending') pending++
    }
  }
  return pending
}

/** Test entry point: the request ids of the visualization slots written for the expression. */
export function visualizationSlotsOf(nodeExternalId: string): string[] {
  const keys: string[] = []
  for (const slots of visSlotsMaps)
    for (const [key, slot] of slots.entries())
      if (slot.get(VIS_SLOT_FIELDS.nodeExternalId) === nodeExternalId) keys.push(key)
  return keys
}

type VisualizationAnswer = (args: string[]) => unknown
const visualizationAnswers = new Map<string, VisualizationAnswer>()

/**
 * Test entry point: answer the requests for `preprocessor` by their arguments, from now until the
 * test ends. `undefined` leaves a request waiting (it is asked again when another answer is set);
 * an error that is thrown is the visualization's failure. With `all`, the requests answered before
 * are answered again too, as when the node is computed again.
 */
export function answerVisualization(
  preprocessor: string,
  answer: VisualizationAnswer,
  which: 'waiting' | 'all' = 'waiting',
) {
  visualizationAnswers.set(preprocessor, answer)
  for (const slots of visSlotsMaps)
    for (const [, slot] of slots.entries()) {
      const request = slot.get(VIS_SLOT_FIELDS.request) as VisRequestPreprocessor | undefined
      if (request == null || slotPreprocessorKey(request) !== preprocessor) continue
      if (which === 'all' || slot.get(VIS_SLOT_FIELDS.status) === 'pending')
        maybeRespondToSlot(slot)
    }
}

/** Test entry point: every visualization with `preprocessor` fails, as when its node does. */
export function failVisualization(preprocessor: string, message: string) {
  const fail = () => {
    throw new Error(message)
  }
  answerVisualization(preprocessor, fail, 'all')
}

/** Answer the slot as {@link answerVisualization} says; whether it says anything of it. */
function answeredByTest(slot: YMap<unknown>, key: string, request: VisRequestPreprocessor) {
  const answer = visualizationAnswers.get(key)
  if (!answer) return false
  try {
    const data = answer(slotPositionalArgs(request))
    if (data !== undefined) writeSlotResponse(slot, encodeJSON(data))
  } catch (error) {
    slot.doc?.transact(() => {
      slot.set(VIS_SLOT_FIELDS.failure, { message: (error as Error).message })
      slot.set(VIS_SLOT_FIELDS.status, 'failed')
    })
  }
  return true
}

/** Write response bytes + `status: 'ready'` into `slot`. */
function writeSlotResponse(slot: YMap<unknown>, bytes: Uint8Array): void {
  const doc = slot.doc
  if (!doc) return
  doc.transact(() => {
    slot.set(VIS_SLOT_FIELDS.response, bytes)
    slot.set(VIS_SLOT_FIELDS.status, 'ready')
  })
}

/** The mocked module documents, to tell which expression ids the engine would execute. */
const mockModuleDocs = new Set<Doc>()

/**
 * Edit the main module as another client does (another window, an MCP tool): the edit reaches the
 * page through the module's document.
 */
export function editMockMain(edit: (module: Ast.MutableModule) => void) {
  for (const doc of mockMainDocs) doc.transact(() => edit(new Ast.MutableModule(doc)))
}
const mockMainDocs = new Set<Doc>()

/** Whether `id` is the external id of the body of a method of a mocked module. */
function isMethodBodyId(id: string | undefined): boolean {
  if (id == null) return false
  for (const doc of mockModuleDocs) {
    const root = new Ast.MutableModule(doc).root()
    if (!(root instanceof Ast.BodyBlock)) continue
    for (const statement of root.statements()) {
      if (statement instanceof Ast.FunctionDef && statement.body?.externalId === id) return true
    }
  }
  return false
}

/**
 * Whether `id` is an expression strictly inside a node's binding expression (`x = <here>`). The
 * engine caches the values of binding expressions and self arguments only (`CachePreferenceAnalysis`),
 * so a visualization attached to any other expression is answered only when that expression is
 * computed again, which the mock never does.
 */
function isInsideNodeExpression(id: string | undefined): boolean {
  if (id == null) return false
  for (const doc of mockModuleDocs) {
    const root = new Ast.MutableModule(doc).root()
    if (!(root instanceof Ast.BodyBlock)) continue
    for (const statement of root.statements()) {
      if (!(statement instanceof Ast.FunctionDef) || !(statement.body instanceof Ast.BodyBlock))
        continue
      for (const line of statement.body.statements()) {
        if (!(line instanceof Ast.Assignment)) continue
        let inside = false
        Ast.visitRecursive(line.expression, (ast) => {
          if (ast.externalId === id && id !== line.expression.externalId) inside = true
          return !inside
        })
        if (inside) return true
      }
    }
  }
  return false
}

/** Whether `request` is a method-pointer widget query sent with `subject_is_type` (no subject). */
function isSubjectlessWidgetQuery(request: VisRequestPreprocessor): boolean {
  return (
    isWidgetQuery(request) &&
    !(typeof request.expression === 'object' && 'inFrame' in request.expression) &&
    slotPositionalArgs(request)[5] === 'True'
  )
}

/** If the slot's preprocessor is mocked, write the mock bytes into it. */
function maybeRespondToSlot(slot: YMap<unknown>): void {
  const request = slot.get(VIS_SLOT_FIELDS.request) as VisRequestPreprocessor | undefined
  if (!request) return
  const key = slotPreprocessorKey(request)
  if (!key) return
  if (answeredByTest(slot, key, request)) return
  // A visualization of an expression in a sampled call's body: evaluated from the stored sample.
  if (mockBodyVisualization && !isOneShotSlot(slot)) {
    const id = slot.get(VIS_SLOT_FIELDS.nodeExternalId) as string | undefined
    const call = storedCallWithValueOf(
      id,
      slot.get(VIS_SLOT_FIELDS.contextId) as string | undefined,
    )
    if (call != null && id != null) {
      writeSlotResponse(slot, encodeJSON(mockBodyVisualization(call, id)))
      return
    }
  }
  // A direct widget query (the format of a dropped file, #489) is answered only in the context
  // the engine would run it in: a method's body. In the definition itself nothing ever
  // runs, so the real engine never answers there.
  if (
    isWidgetQuery(request) &&
    typeof request.expression === 'object' &&
    'inFrame' in request.expression &&
    !isMethodBodyId(slot.get(VIS_SLOT_FIELDS.nodeExternalId) as string | undefined)
  ) {
    return
  }
  // A query with no subject attached inside a node, where the engine keeps no value: it would be
  // answered only when the node runs again (Note [A Query With No Subject Hangs On Its Node]).
  if (
    isSubjectlessWidgetQuery(request) &&
    isInsideNodeExpression(slot.get(VIS_SLOT_FIELDS.nodeExternalId) as string | undefined)
  ) {
    return
  }
  if (
    isWidgetQuery(request) &&
    typeof request.expression === 'object' &&
    !('inFrame' in request.expression) &&
    maybeAnswerResolverQuery(slot, request, key)
  )
    return
  const delayed = typeDefaultDelayMs > 0 && key.startsWith(RESOLVE_TYPE_KEY)
  // Every change to the slots visits each pending slot again: a delayed answer is already on its way.
  if (delayed && delayedTypeDefaults.get(slot) === request) return
  const bytes = responseBytesFor(key, slotPositionalArgs(request))
  if (!bytes) return
  const response = isWidgetQuery(request) ? asWidgetAnswer(bytes) : bytes
  if (delayed) {
    delayedTypeDefaults.set(slot, request)
    setTimeout(() => {
      // A newer request replaced this one meanwhile: the engine would answer that one instead.
      if (slot.get(VIS_SLOT_FIELDS.request) === request) writeSlotResponse(slot, response)
    }, typeDefaultDelayMs)
  } else writeSlotResponse(slot, response)
}

/**
 * Test entry point: push `data` as the mock response for every slot whose
 * preprocessor matches `preprocessor`. Also caches the bytes for future slots
 * created after this call, and for widget lookups that hit
 * {@link mockWidgetConfigurations}.
 */
export function updateVisualizationData(preprocessor: string, data: unknown): void {
  const bytes = encodeJSON(data)
  preprocessorOverrides.set(preprocessor, bytes)
  mockWidgetConfigurations.set(preprocessor, bytes)
  for (const slots of visSlotsMaps) {
    for (const [, slot] of slots.entries()) {
      const request = slot.get(VIS_SLOT_FIELDS.request) as VisRequestPreprocessor | undefined
      if (!request) continue
      if (slotPreprocessorKey(request) === preprocessor)
        writeSlotResponse(slot, isWidgetQuery(request) ? asWidgetAnswer(bytes) : bytes)
    }
  }
}

/**
 * Stable guid for the mock vis subdoc, so the provider can recognize the
 * subdoc room when the client opens a WebSocket for it.
 */
const MOCK_VIS_SUBDOC_GUID = 'mock-visualizations-subdoc'

const directory = mockFsDirectoryHandle(fileTree, '(root)')

export const mockDataHandler = mockDataWSHandler(async (segments) => {
  if (!segments.length) return
  // (The mock tells the library's files by their path alone: the project has no such folder.)
  const [folder, name] = segments
  if (folder === 'visualizations' && name != null && mockLibrary?.files[name] != null) {
    return new TextEncoder().encode(mockLibrary.files[name]).buffer as ArrayBuffer
  }
  let file
  try {
    let dir = directory
    for (const segment of segments.slice(0, -1)) {
      dir = await dir.getDirectoryHandle(segment)
    }
    const fileHandle = await dir.getFileHandle(segments.at(-1)!)
    file = await fileHandle.getFile()
  } catch {
    return
  }
  return await file?.arrayBuffer()
}, writeMockFile)

/**
 * The mock ydoc server's session (Note [A New Server Session] in `ydoc-shared`'s `yjsModel.ts`):
 * every index doc it serves is marked with it, the same one for each connection, so that a socket
 * that merely reconnects is not taken for a new session.
 */
let mockServerSession = 'mock-server-session-0'
/** The index docs of the mock ydoc server's open connections, for {@link replaceMockServerSession}. */
const mockIndexDocs = new Set<Doc>()

/**
 * Start a new mock ydoc server session, as a restarted ydoc host would: the open index docs get
 * the new session's id, and the GUI makes its project stores again. The new connections' module
 * docs are loaded afresh from the mocked sources ({@link setMockMainFile} changes them "on disk"),
 * so edits the old ones received are not in them, as edits that never reached the file.
 */
export function replaceMockServerSession() {
  mockServerSession = `mock-server-session-${crypto.randomUUID()}`
  for (const doc of mockIndexDocs) new DistributedProject(doc).markServerSession(mockServerSession)
}

/** The environment the GUI last set on an execution context, since {@link setMockExecutionMode}. */
let lastExecutionEnvironment: string | undefined

/**
 * Sets the execution mode of every project the mock ydoc server serves, as the user's switch
 * between Design and Live does: it is the project's `executionMode` setting. The GUI has taken the
 * change up once {@link mockExecutionEnvironment} answers the matching environment.
 */
export function setMockExecutionMode(mode: 'design' | 'live') {
  lastExecutionEnvironment = undefined
  for (const doc of mockIndexDocs) new DistributedProject(doc).settings.set('executionMode', mode)
}

/** The environment the GUI last set on an execution context since {@link setMockExecutionMode}. */
export function mockExecutionEnvironment(): string | undefined {
  return lastExecutionEnvironment
}

/**
 * Forget the pages an earlier test connected: its session replacements, its documents (an edit
 * made "by another client" must not reach them), its visualization slots and what it asked for.
 */
function resetMockYdocServer() {
  mockServerSession = 'mock-server-session-0'
  mockIndexDocs.clear()
  mockModuleDocs.clear()
  mockMainDocs.clear()
  visSlotsMaps.clear()
  visualizationRequests.length = 0
  mockModuleUpdateLog.length = 0
  lastExecutionEnvironment = undefined
}

/**
 * Put every override and record of the mock back to what a worker starts with. They are state of
 * this module, which outlives a test; the automatic `mockState` fixture (`base.ts`) calls this
 * before each one.
 */
export function resetMockState() {
  mockLibrary = undefined
  restoreMockMainFile()
  restoreMockImages()
  restoreMockWidgetConfigurations()
  clearPreprocessorOverrides()
  clearMockExecutionContexts()
  restoreMockCallSamples()
  resetMockYdocServer()
  brokenPageRequests = 0
  mockCallSampleSnapshot = 0
}

export const mockYdocProvider = (room: string, doc: Doc) => {
  const srcFiles: Record<string, string> = fileTree.src
  if (room === 'index') {
    mockIndexDocs.add(doc)
    doc.on('destroy', () => mockIndexDocs.delete(doc))
    new DistributedProject(doc).markServerSession(mockServerSession)
    const modules = doc.getMap('modules')
    for (const file in srcFiles) modules.set(file, new Doc({ guid: `mock-${file}` }))
    // Install a vis subdoc placeholder so the client resolves the
    // visualizations container to a loadable subdoc and opens the matching
    // WebSocket room. The guid is fixed so the provider can recognize the
    // vis room when that second connection arrives.
    const visContainer = doc.getMap<Doc>('visualizations')
    visContainer.set(VISUALIZATIONS_SUBDOC_KEY, new Doc({ guid: MOCK_VIS_SUBDOC_GUID }))
    // The ydoc server's control channel (`ydoc-shared/ydocControl`): every flush succeeds.
    const control = new YjsChannel<string>(doc, YDOC_CONTROL_CHANNEL)
    control.subscribe((raw) => {
      const message = parseControlMessage(raw)
      if (message?.type === 'flush')
        control.send(encodeControlMessage({ type: 'flushed', id: message.id, ok: true }))
    })
  } else if (room === MOCK_VIS_SUBDOC_GUID) {
    const vis = new Visualizations(doc)
    // Retained for the lifetime of the mock process. Playwright page teardown
    // destroys the page-level WebSockets anyway, and iterating a stale map is
    // harmless - its slots resolve to `.doc === null` and the write is a
    // no-op.
    visSlotsMaps.add(vis.slots)
    vis.slots.observe((event) => {
      for (const [key, change] of event.changes.keys) {
        const request = change.action === 'add' && vis.slots.get(key)?.get(VIS_SLOT_FIELDS.request)
        if (request) visualizationRequests.push(request as VisRequestPreprocessor)
      }
    })
    vis.slots.observe((event) => {
      for (const [key, change] of event.changes.keys) {
        if (change.action === 'add') {
          const slot = vis.slots.get(key)
          mockSlotLog.push({
            op: 'attach',
            slot: key,
            node: slot?.get(VIS_SLOT_FIELDS.nodeExternalId) as string | undefined,
            inFrame: slot && oneShotCode(slot),
          })
        } else if (change.action === 'delete') {
          const old = change.oldValue as YMap<unknown> | undefined
          mockSlotLog.push({
            op: 'detach',
            slot: key,
            node: old?.get?.(VIS_SLOT_FIELDS.nodeExternalId) as string | undefined,
            inFrame: old?.get && oneShotCode(old),
          })
        }
      }
    })
    vis.slots.observeDeep(() => {
      for (const [, slot] of vis.slots.entries()) {
        const status = slot.get(VIS_SLOT_FIELDS.status)
        if (status !== 'pending') continue
        maybeRespondToSlot(slot)
      }
    })
  } else if (room.startsWith('mock-')) {
    const fileContents = srcFiles[room.slice('mock-'.length)]
    if (fileContents) {
      const mod = new Ast.MutableModule(doc)
      mod.syncToCode(fileContents)
      if (room === 'mock-Main.enso') {
        applyMockOpenFrames(mod)
        applyMockNodeStates(mod)
      }
      mockModuleDocs.add(doc)
      if (room === 'mock-Main.enso') {
        mockMainDocs.add(doc)
        // An edit of the code (not of metadata) is an execution of the contexts that sample.
        let lastCode = mod.root()?.code()
        doc.on('update', () => {
          const code = new Ast.MutableModule(doc).root()?.code()
          mockModuleUpdateLog.push({ codeChanged: code !== lastCode })
          if (code === lastCode) return
          lastCode = code
          runMockExecutions()
        })
      }
    }
  }
}

/// <reference types="wicg-file-system-access" />
export interface FileTree {
  [name: string]: FileTree | string | ArrayBuffer
}

function arrayIsSame(a: unknown[], b: unknown) {
  return Array.isArray(b) && a.length === b.length && a.every((item, i) => b[i] === item)
}

/** TODO: add docs here. */
export function mockFsFileHandle(
  contents: string | ArrayBuffer,
  name: string,
  path: string[] = [],
): FileSystemFileHandle {
  return {
    kind: 'file',
    isFile: true,
    isDirectory: false,
    // Spreaded to avoid excess property error.
    ...{ _path: path },
    name,
    queryPermission() {
      // Unimplemented.
      throw new Error('Cannot query permission in a read-only mock.')
    },
    requestPermission() {
      // Unimplemented.
      throw new Error('Cannot request permission in a read-only mock.')
    },
    async isSameEntry(other) {
      return this.kind === other.kind && '_path' in other && arrayIsSame(path, other._path)
    },
    async getFile() {
      return new File([contents], name)
    },
    createWritable() {
      throw new Error('Cannot create a writable strean from a read-only mock.')
    },
  }
}

/** TODO: Add docs */
export function mockFsDirectoryHandle(
  tree: FileTree,
  name: string,
  path: string[] = [],
): FileSystemDirectoryHandle {
  type Entry = FileSystemDirectoryHandle | FileSystemFileHandle
  // The iterators are declared `undefined`-returning, not inferred: TypeScript 6's DOM lib types
  // them as `FileSystemDirectoryHandleAsyncIterator`, whose return type is `BuiltinIteratorReturn`
  // (`undefined`), while an unannotated generator returns `void`. They are shared by the methods
  // below, rather than called through `this`, because `this.values()` resolves to the older
  // `@types/wicg-file-system-access` overload, whose `AsyncIterableIterator` the DOM lib rejects.
  async function* keys(): AsyncGenerator<string, undefined> {
    for (const name in tree) yield name
  }
  async function* values(): AsyncGenerator<Entry, undefined> {
    for await (const [, entry] of entries()) yield entry
  }
  async function* entries(): AsyncGenerator<[string, Entry], undefined> {
    for (const name in tree) {
      const entry = tree[name]!
      if (typeof entry === 'string' || entry instanceof ArrayBuffer) {
        yield [name, mockFsFileHandle(entry, name, [...path, name])]
      } else {
        yield [name, mockFsDirectoryHandle(entry, name, [...path, name])]
      }
    }
  }
  return {
    kind: 'directory',
    isFile: false,
    isDirectory: true,
    name,
    // Spreaded to avoid excess property error.
    ...{ _path: path },
    async isSameEntry(other) {
      return this.kind === other.kind && '_path' in other && arrayIsSame(path, other._path)
    },
    async resolve(possibleDescendant) {
      if (!('_path' in possibleDescendant)) return null
      if (!Array.isArray(possibleDescendant._path)) return null
      if (possibleDescendant._path.length < path.length) return null
      if (possibleDescendant._path.slice(0, path.length).some((segment, i) => segment !== path[i]))
        return null
      const descendantPath: string[] = possibleDescendant._path
      return descendantPath.slice(path.length)
    },
    queryPermission() {
      // Unimplemented.
      throw new Error('Cannot query permission in a read-only mock.')
    },
    requestPermission() {
      // Unimplemented.
      throw new Error('Cannot request permission in a read-only mock.')
    },
    async getDirectoryHandle(name) {
      const entry = tree[name]
      if (!entry || typeof entry === 'string' || entry instanceof ArrayBuffer) {
        const error = new DOMException(
          `The directory '${[...path, name].join('/')}' was not found.`,
          'NotFoundError',
        )
        throw error
      }
      return mockFsDirectoryHandle(entry, name, [...path, name])
    },
    async getFileHandle(name) {
      const entry = tree[name]
      if (entry == null || (typeof entry !== 'string' && !(entry instanceof ArrayBuffer))) {
        const error = new DOMException(
          `The file '${[...path, name].join('/')}' could not be found.`,
          'NotFoundError',
        )
        throw error
      }
      return mockFsFileHandle(entry, name, [...path, name])
    },
    getDirectory(name) {
      return this.getDirectoryHandle(name)
    },
    getFile(name) {
      return this.getFileHandle(name)
    },
    async removeEntry() {
      throw new Error('Cannot remove an entry from a read-only mock.')
    },
    keys,
    values,
    getEntries: values,
    entries,
    [Symbol.asyncIterator]: entries,
  }
}

/** For the mock's own tests: the call a context's stored entry holds a value of the expression for. */
export function mockStoredCallFor(expressionId: string, contextId: string): number | undefined {
  return storedCallWithValueOf(expressionId, contextId)
}
