/**
 * @file A module responsible for translating file edits between the Yjs document updates and the
 * Language server protocol structures.
 */

import diff from 'fast-diff'
import * as Ast from 'ydoc-shared/ast'
import type { EnsoFileParts } from 'ydoc-shared/ensoFile'
import type { TextEdit } from 'ydoc-shared/languageServerTypes'
import { assert } from 'ydoc-shared/util/assert'
import {
  IdMap,
  ModuleDoc,
  visMetadataEquals,
  type ExternalId,
  type VisualizationMetadata,
} from 'ydoc-shared/yjsModel'
import * as fileFormat from './fileFormat'

/**
 * The simulated metadata of this size takes c.a. 1 second on my machine. It should be quite
 * bearable, even on slower machines.
 *
 * Full benchmark results (from edits.bench.ts):
 *   name                hz        min        max       mean        p75        p99       p995       p999      rme  samples
 * · Diffing 10000   8.7370     108.66     132.93     114.46     111.73     132.93     132.93     132.93  ±11.28%        5
 * · Diffing 15000   4.0483     239.82     257.99     247.02     257.99     257.99     257.99     257.99   ±9.71%        3
 * · Diffing 20000   2.1577     462.40     464.52     463.46     464.52     464.52     464.52     464.52   ±2.90%        2
 * · Diffing 25000   1.3744     727.61     727.61     727.61     727.61     727.61     727.61     727.61   ±0.00%        1
 * · Diffing 30000   0.9850   1,015.25   1,015.25   1,015.25   1,015.25   1,015.25   1,015.25   1,015.25   ±0.00%        1
 * · Diffing 35000   0.6934   1,442.27   1,442.27   1,442.27   1,442.27   1,442.27   1,442.27   1,442.27   ±0.00%        1
 * · Diffing 40000   0.5141   1,945.24   1,945.24   1,945.24   1,945.24   1,945.24   1,945.24   1,945.24   ±0.00%        1
 * · Diffing 50000   0.3315   3,016.59   3,016.59   3,016.59   3,016.59   3,016.59   3,016.59   3,016.59   ±0.00%        1
 * · Diffing 60000   0.2270   4,405.46   4,405.46   4,405.46   4,405.46   4,405.46   4,405.46   4,405.46   ±0.00%        1
 * · Diffing 70000   0.1602   6,240.52   6,240.52   6,240.52   6,240.52   6,240.52   6,240.52   6,240.52   ±0.00%        1
 * · Diffing 80000   0.1233   8,110.54   8,110.54   8,110.54   8,110.54   8,110.54   8,110.54   8,110.54   ±0.00%        1
 * · Diffing 90000   0.0954  10,481.47  10,481.47  10,481.47  10,481.47  10,481.47  10,481.47  10,481.47   ±0.00%        1
 * · Diffing 100000  0.0788  12,683.46  12,683.46  12,683.46  12,683.46  12,683.46  12,683.46  12,683.46   ±0.00%        1
 * · Diffing 250000  0.0107  93,253.97  93,253.97  93,253.97  93,253.97  93,253.97  93,253.97  93,253.97   ±0.00%        1
 */
const MAX_SIZE_FOR_NORMAL_DIFF = 30000

interface AppliedUpdates {
  newCode: string | undefined
  newIdMap: IdMap | undefined
  newPersistedIdMap: IdMap | undefined
  newMetadata: fileFormat.IdeMetadata | undefined
}

/**
 * Return an object containing updated versions of relevant fields, given an update payload.
 * `resendAll` updates every field, for changes made before `update` that were never sent.
 */
export function applyDocumentUpdates(
  doc: ModuleDoc,
  synced: EnsoFileParts,
  update: Ast.ModuleUpdate | undefined,
  resendAll = false,
): AppliedUpdates {
  const codeChanged =
    resendAll || update?.nodesUpdated.size || update?.nodesAdded.size || update?.nodesDeleted.size
  let idsChanged = false
  let metadataChanged = !!update?.widgetMetadataUpdated.size
  for (const { changes } of update?.metadataUpdated ?? []) {
    for (const [key] of changes) {
      if (key === 'externalId') {
        idsChanged = true
      } else {
        metadataChanged = true
      }
    }
    if (idsChanged && metadataChanged) break
  }

  let newIdMap = undefined
  let newPersistedIdMap = undefined
  let newCode = undefined
  let newMetadata: fileFormat.IdeMetadata | undefined = undefined

  const syncModule = new Ast.MutableModule(doc.ydoc)
  const root = syncModule.root()
  assert(root != null)

  if (codeChanged || idsChanged || metadataChanged) {
    // Update the metadata object.
    // Depth-first key order keeps diffs small.
    newMetadata = {
      node: {},
      widget: {},
      import: {}, // "import" is required by older versions (even though they don't use it)
    }
    Ast.visitRecursive(root, (ast) => {
      const nodeEntry = nodeMetadataToFile(ast.nodeMetadata)
      if (nodeEntry) newMetadata!.node[ast.externalId] = nodeEntry
      const widgets = ast.widgetsMetadata()
      if (!widgets.entries().next().done) {
        if (newMetadata!.widget == null) newMetadata!.widget = {}
        newMetadata!.widget[ast.externalId] = Object.fromEntries(
          widgets.entries() as IterableIterator<[string, Record<string, unknown>]>,
        )
      }
    })
  }

  if (codeChanged || idsChanged || metadataChanged || synced.idMapJson == null) {
    const { code, info } = Ast.printWithSpans(root)
    if (codeChanged) newCode = code
    const idMap = Ast.spanMapToIdMap(info)
    if (codeChanged || idsChanged || synced.idMapJson == null) newIdMap = idMap
    newPersistedIdMap = newMetadata && getIdMapToPersist(idMap, newMetadata)
  }

  return { newCode, newIdMap, newPersistedIdMap, newMetadata }
}

/**
 * Copy a cached appearance, omitting absent fields so they are not written as keys. Sizes are rounded
 * to whole pixels, and one that the file format does not accept is left out.
 */
function copyCachedAppearance(
  cached:
    { readonly [K in keyof Ast.CachedAppearance]: Ast.CachedAppearance[K] | undefined } | undefined,
): Ast.CachedAppearance | undefined {
  if (!cached) return undefined
  const { color, icon } = cached
  const bareSize = wholePixels(cached.bareSize)
  const openSize = wholePixels(cached.openSize)
  if (color == null && icon == null && !bareSize && !openSize) return undefined
  return {
    ...(color != null ? { color } : {}),
    ...(icon != null ? { icon } : {}),
    ...(bareSize ? { bareSize } : {}),
    ...(openSize ? { openSize } : {}),
  }
}

function wholePixels(size: Ast.CachedSize | undefined): Ast.CachedSize | undefined {
  if (!size) return undefined
  const rounded = { width: Math.round(size.width), height: Math.round(size.height) }
  return fileFormat.cachedSize.safeParse(rounded).success ? rounded : undefined
}

function isSameAppearance(
  a: Ast.CachedAppearance | undefined,
  b: Ast.CachedAppearance | undefined,
): boolean {
  const isSameSize = (a: Ast.CachedSize | undefined, b: Ast.CachedSize | undefined) =>
    a?.width === b?.width && a?.height === b?.height
  return (
    a?.color === b?.color &&
    a?.icon === b?.icon &&
    isSameSize(a?.bareSize, b?.bareSize) &&
    isSameSize(a?.openSize, b?.openSize)
  )
}

type FileDisplaced = NonNullable<fileFormat.NodeMetadata['displaced']>

function displacedToFile(
  d: Ast.DeepReadonly<Ast.NodeDisplacementMetadata> | undefined,
): FileDisplaced | undefined {
  if (!d) return undefined
  return {
    home: [Math.round(d.home.x), Math.round(-d.home.y)],
    at: [Math.round(d.at.x), Math.round(-d.at.y)],
    by: d.by.map(({ id, gap, dir }) => ({ id, gap, dir })),
    ...(d.under?.length ? { under: [...d.under] } : {}),
  }
}

function displacedFromFile(d: FileDisplaced | undefined): Ast.NodeDisplacementMetadata | undefined {
  if (!d) return undefined
  return {
    home: { x: d.home[0], y: -d.home[1] },
    at: { x: d.at[0], y: -d.at[1] },
    by: d.by.map(({ id, gap, dir }) => ({ id: id as ExternalId, gap, dir })),
    ...(d.under?.length ? { under: d.under as ExternalId[] } : {}),
  }
}

type FilePosition = fileFormat.NodeMetadata['position']

/** Parts that are absent have no key, so that a file without them keeps its bytes. */
function positionToFile(position: Ast.DeepReadonly<Ast.NodePositionMetadata>): FilePosition {
  const { x, y, inFrame, home, contacts, earlier } = position
  return {
    vector: [Math.round(x), Math.round(-y)],
    ...(inFrame ? { inFrame } : {}),
    ...(home ? { home } : {}),
    ...(contacts?.length ? { contacts: contacts.map(({ id, gap }) => ({ id, gap })) } : {}),
    ...(earlier ? { earlier: [Math.round(earlier.x), Math.round(-earlier.y)] } : {}),
  }
}

function positionFromFile(position: FilePosition): Ast.NodePositionMetadata {
  const { vector, inFrame, home, contacts, earlier } = position
  return Ast.normalizePosition({
    x: vector[0],
    y: -vector[1],
    inFrame,
    home,
    contacts: contacts?.map(({ id, gap }) => ({ id: id as ExternalId, gap })),
    earlier: earlier && { x: earlier[0], y: -earlier[1] },
  })
}

/** Whether the file has the node where the document has it: the file holds whole pixels. */
function isSamePlace(inDocument: Ast.NodePositionMetadata, inFile: Ast.NodePositionMetadata) {
  return (
    Math.round(inDocument.x) === inFile.x &&
    Math.round(inDocument.y) === inFile.y &&
    inDocument.inFrame === inFile.inFrame
  )
}

/**
 * The file representation of a node's metadata, or `undefined` if the node has nothing to save.
 * Only nodes with a position (or a visualization, which implies one) are saved.
 */
export function nodeMetadataToFile(
  metadata: Ast.NodeMetadata,
): fileFormat.NodeMetadata | undefined {
  let pos = metadata.get('position')
  const vis = metadata.get('visualization')
  if (vis && !pos) pos = { x: 0, y: 0 }
  if (!pos) return undefined
  // Key order is part of the file format: new keys go last so existing files keep their bytes.
  return {
    position: positionToFile(pos),
    visualization: vis && translateVisualizationToFile(vis),
    colorOverride: metadata.get('colorOverride'),
    displayMode: metadata.get('displayMode'),
    cachedAppearance: copyCachedAppearance(metadata.get('cachedAppearance')),
    displaced: displacedToFile(metadata.get('displaced')),
    frame: copyFrame(metadata.get('frame')),
    frameCall: metadata.get('frameCall'),
    frameSize: copyFrameSize(metadata.get('frameSize')),
    argumentRows: metadata.get('argumentRows'),
  }
}

/** Update a node's Yjs metadata from its file representation, setting only fields that differ. */
export function applyNodeMetadataFromFile(
  metadata: Ast.MutableNodeMetadata,
  meta: fileFormat.NodeMetadata,
) {
  const oldPos = metadata.get('position')
  const newPos = positionFromFile(meta.position)
  // The file has no height: one that the document has is no difference, and stays with the place.
  if (oldPos?.h && isSamePlace(oldPos, newPos)) newPos.h = oldPos.h
  if (!Ast.positionEquals(oldPos, newPos)) metadata.set('position', newPos)
  const oldVis = metadata.get('visualization')
  const newVis = meta.visualization && translateVisualizationFromFile(meta.visualization)
  if (!visMetadataEquals(newVis, oldVis)) metadata.set('visualization', newVis)
  const oldColorOverride = metadata.get('colorOverride')
  const newColorOverride = meta.colorOverride
  if (oldColorOverride !== newColorOverride) metadata.set('colorOverride', newColorOverride)
  const oldDisplayMode = metadata.get('displayMode')
  const newDisplayMode = meta.displayMode
  if (oldDisplayMode !== newDisplayMode) metadata.set('displayMode', newDisplayMode)
  // The document's own value: a size in it that is not in whole pixels is replaced.
  const oldCached = metadata.get('cachedAppearance')
  const newCached = copyCachedAppearance(meta.cachedAppearance)
  if (!isSameAppearance(oldCached, newCached)) metadata.set('cachedAppearance', newCached)
  const oldDisplaced = metadata.get('displaced')
  const newDisplaced = displacedFromFile(meta.displaced)
  if (JSON.stringify(oldDisplaced ?? null) !== JSON.stringify(newDisplaced ?? null))
    metadata.set('displaced', newDisplaced)
  const oldFrame = metadata.get('frame')
  const newFrame = copyFrame(meta.frame)
  if (oldFrame?.open !== newFrame?.open || oldFrame?.call !== newFrame?.call)
    metadata.set('frame', newFrame)
  if (metadata.get('frameCall') !== meta.frameCall) metadata.set('frameCall', meta.frameCall)
  const oldSize = metadata.get('frameSize')
  const newSize = copyFrameSize(meta.frameSize)
  if (oldSize?.width !== newSize?.width || oldSize?.height !== newSize?.height)
    metadata.set('frameSize', newSize)
  if (metadata.get('argumentRows') !== meta.argumentRows)
    metadata.set('argumentRows', meta.argumentRows)
}

/** The widget metadata of a file, by the external ids of the expressions it belongs to. */
type FileWidgets = fileFormat.IdeMetadata['widget']

/**
 * Update the widget metadata of all of `root` from its file representation. What the file does not
 * have any more is removed, unless it does not say what it has (it has no metadata section, say, as
 * an editor may have dropped it).
 *
 * After a merge, `common` is the file's metadata before the change: only what differs from it is
 * applied, and what was edited here since then stays.
 */
export function applyWidgetMetadataFromFile(
  root: Ast.MutableAst,
  astOf: (id: ExternalId) => Ast.Ast | undefined,
  file: FileWidgets,
  common?: { readonly widget?: FileWidgets },
) {
  if (file == null) return
  const isSame = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
  const isChanged = (id: string, key: string) =>
    !common || !isSame(file[id]?.[key], common.widget?.[id]?.[key])
  for (const [id, widgets] of Object.entries(file)) {
    const ast = astOf(id as ExternalId)
    if (!ast) continue
    const metadata = root.module.getVersion(ast).mutableWidgetsMetadata()
    for (const [key, widget] of Object.entries(widgets))
      if (isChanged(id, key) && !isSame(metadata.get(key), widget)) metadata.set(key, widget)
  }
  Ast.visitRecursive(root, (ast) => {
    const id = ast.externalId
    const gone = [...ast.widgetsMetadata()].filter(
      ([key, widget]) =>
        file[id]?.[key] === undefined && (!common || isSame(widget, common.widget?.[id]?.[key])),
    )
    if (gone.length === 0) return
    const metadata = root.module.getVersion(ast).mutableWidgetsMetadata()
    for (const [key] of gone) metadata.delete(key)
  })
}

function copyFrameSize(
  size: Ast.DeepReadonly<{ width: number; height: number }> | undefined,
): { width: number; height: number } | undefined {
  return size && { width: size.width, height: size.height }
}

function copyFrame(
  frame: Ast.DeepReadonly<{ open: boolean; call?: number | undefined }> | undefined,
): { open: boolean; call?: number } | undefined {
  return (
    frame && (frame.call != null ? { open: frame.open, call: frame.call } : { open: frame.open })
  )
}

/**
 * Get the subset of idMap which should be persisted in file.
 */
export function getIdMapToPersist(
  idMap: IdMap,
  metadata: fileFormat.IdeMetadata,
): IdMap | undefined {
  const entriesIntersection = idMap
    .entries()
    .filter(([, id]) => id in metadata.node || id in (metadata.widget ?? {}))
  return new IdMap(entriesIntersection)
}

function translateVisualizationToFile(
  vis: VisualizationMetadata,
): fileFormat.VisualizationMetadata | undefined {
  let project = undefined
  switch (vis.identifier?.module.kind) {
    case 'Builtin':
      project = { project: 'Builtin' } as const
      break
    case 'CurrentProject':
      project = { project: 'CurrentProject' } as const
      break
    case 'Library':
      project = { project: 'Library', contents: vis.identifier.module.name } as const
      break
  }
  return {
    show: vis.visible,
    width: vis.width ?? undefined,
    height: vis.height ?? undefined,
    ...(project == null || vis.identifier == null ?
      {}
    : {
        project: project,
        name: vis.identifier.name,
      }),
  }
}

/**
 * Convert from the serialized file representation of visualization metadata
 * to the internal representation.
 */
export function translateVisualizationFromFile(
  vis: fileFormat.VisualizationMetadata,
): VisualizationMetadata | undefined {
  let module
  switch (vis.project?.project) {
    case 'Builtin':
      module = { kind: 'Builtin' } as const
      break
    case 'CurrentProject':
      module = { kind: 'CurrentProject' } as const
      break
    case 'Library':
      module = { kind: 'Library', name: vis.project.contents } as const
      break
    default:
      module = null
  }
  return {
    identifier: module && vis.name ? { name: vis.name, module } : null,
    visible: vis.show,
    width: vis.width ?? null,
    height: vis.height ?? null,
  }
}

/**
 * A simplified diff algorithm.
 *
 * The `fast-diff` package uses Myers' https://neil.fraser.name/writing/diff/myers.pdf with some
 * optimizations to generate minimal diff. Unfortunately, even this algorithm is still too slow
 * for our metadata. Therefore we need to use faster algorithm which will not produce theoretically
 * minimal diff.
 *
 * This is quick implementation making diff which just replaces entire string except common prefix
 * and suffix.
 */
export function stupidFastDiff(oldString: string, newString: string): diff.Diff[] {
  const minLength = Math.min(oldString.length, newString.length)
  let commonPrefixLen, commonSuffixLen
  for (commonPrefixLen = 0; commonPrefixLen < minLength; ++commonPrefixLen)
    if (oldString[commonPrefixLen] !== newString[commonPrefixLen]) break
  if (oldString.length === newString.length && oldString.length === commonPrefixLen)
    return [[0, oldString]]
  for (commonSuffixLen = 0; commonSuffixLen < minLength - commonPrefixLen; ++commonSuffixLen)
    if (oldString.at(-1 - commonSuffixLen) !== newString.at(-1 - commonSuffixLen)) break
  const commonPrefix = oldString.substring(0, commonPrefixLen)
  const removed = oldString.substring(commonPrefixLen, oldString.length - commonSuffixLen)
  const added = newString.substring(commonPrefixLen, newString.length - commonSuffixLen)
  const commonSuffix = oldString.substring(oldString.length - commonSuffixLen, oldString.length)
  return (commonPrefix ? ([[0, commonPrefix]] as diff.Diff[]) : [])
    .concat(removed ? [[-1, removed]] : [])
    .concat(added ? [[1, added]] : [])
    .concat(commonSuffix ? [[0, commonSuffix]] : [])
}

/** Return a list of text edits describing how to turn one string into another. */
export function applyDiffAsTextEdits(
  lineOffset: number,
  oldString: string,
  newString: string,
  columnOffset = 0,
): TextEdit[] {
  const changes =
    oldString.length + newString.length > MAX_SIZE_FOR_NORMAL_DIFF ?
      stupidFastDiff(oldString, newString)
    : diff(oldString, newString)
  let newIndex = 0
  let lineNum = lineOffset
  let lineStartIdx = -columnOffset
  const edits = []
  for (const [op, text] of changes) {
    if (op === 1) {
      const pos = {
        character: newIndex - lineStartIdx,
        line: lineNum,
      }
      edits.push({ range: { start: pos, end: pos }, text })
      const numLineBreaks = (text.match(/\n/g) ?? []).length
      if (numLineBreaks > 0) {
        lineNum += numLineBreaks
        lineStartIdx = newIndex + text.lastIndexOf('\n') + 1
      }
      newIndex += text.length
    } else if (op === -1) {
      const start = {
        character: newIndex - lineStartIdx,
        line: lineNum,
      }
      const numLineBreaks = (text.match(/\n/g) ?? []).length
      const character =
        numLineBreaks > 0 ?
          text.length - (text.lastIndexOf('\n') + 1)
        : newIndex - lineStartIdx + text.length
      const end = {
        character,
        line: lineNum + numLineBreaks,
      }
      edits.push({ range: { start, end }, text: '' })
    } else if (op === 0) {
      const numLineBreaks = (text.match(/\n/g) ?? []).length
      lineNum += numLineBreaks
      if (numLineBreaks > 0) {
        lineStartIdx = newIndex + text.lastIndexOf('\n') + 1
      }
      newIndex += text.length
    }
  }
  return edits
}

/** Pretty print a code diff for display in the terminal using ANSI escapes to control text colors. */
export function prettyPrintDiff(from: string, to: string): string {
  const colReset = '\x1b[0m'
  const colRed = '\x1b[31m'
  const colGreen = '\x1b[32m'

  const diffs =
    from.length + to.length > MAX_SIZE_FOR_NORMAL_DIFF ? stupidFastDiff(from, to) : diff(from, to)
  if (diffs.length === 1 && diffs[0]![0] === 0) return 'No changes'
  let content = ''
  for (let i = 0; i < diffs.length; i++) {
    const [op, text] = diffs[i]!
    if (op === 1) {
      content += colGreen + text
    } else if (op === -1) {
      content += colRed + text
    } else if (op === 0) {
      content += colReset
      const numNewlines = (text.match(/\n/g) ?? []).length
      if (numNewlines < 2) {
        content += text
      } else {
        const firstNewline = text.indexOf('\n')
        const lastNewline = text.lastIndexOf('\n')
        const firstLine = text.slice(0, firstNewline + 1)
        const lastLine = text.slice(lastNewline + 1)
        const isFirst = i === 0
        const isLast = i === diffs.length - 1
        if (!isFirst) content += firstLine
        if (!isFirst && !isLast) content += '...\n'
        if (!isLast) content += lastLine
      }
    }
  }
  content += colReset
  return content
}
