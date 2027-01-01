import type { Node } from '$/providers/openedProjects/graph'
import { METHOD_TARGET, type CreationTarget } from '$/providers/openedProjects/graph/frameInsertion'
import type { CopiedNode } from '@/components/GraphEditor/copiedNode'
import {
  parseTsvData,
  tableToEnsoExpression,
} from '@/components/GraphEditor/widgets/WidgetTableEditor/tableParsing'
import type { NodeCreationOptions } from '@/composables/nodeCreation'
import { nodeDocumentationText } from '@/util/ast/node'
import { Vec2 } from '@/util/data/vec2'
import { useToast } from '@/util/toast'
import * as iter from 'enso-common/src/utilities/data/iter'
import {
  normalizePosition,
  visualizationSettingsOf,
  type NodePositionMetadata,
} from 'ydoc-shared/ast'

// MIME type in *vendor tree*; see https://www.rfc-editor.org/rfc/rfc6838#section-3.2
// The `web ` prefix is required by Chromium:
// https://developer.chrome.com/blog/web-custom-formats-for-the-async-clipboard-api/.
const ENSO_MIME_TYPE = 'web application/vnd.enso.enso'

/** The data that is copied to the clipboard. */
interface ClipboardData {
  nodes: CopiedNode[]
}

export type { CopiedNode }

/** @internal */
export async function nodesFromClipboardContent(
  clipboardItems: ClipboardItems,
): Promise<CopiedNode[]> {
  return [
    ...(await decodeClipboard(clipboardItems, [ensoDecoder, spreadsheetDecoder, plainTextDecoder])),
  ].flat()
}

const ensoDecoder: ClipboardDecoder<CopiedNode[]> = {
  mimeType: ENSO_MIME_TYPE,
  // Cleaned again: another version of the IDE may have written it.
  decode: async (blob) =>
    (JSON.parse(await blob.text()) as ClipboardData).nodes.map((node) =>
      node.metadata ? { ...node, metadata: copiedNodeMetadata(node.metadata) } : node,
    ),
}
const plainTextDecoder: ClipboardDecoder<CopiedNode[]> = {
  mimeType: 'text/plain',
  decode: async (blob) => [{ expression: await blob.text() }],
}

/**
 * A composable for handling copying and pasting nodes in the GraphEditor. `pasteTarget` says where
 * pasted nodes are written (the method when not given), and, when they cannot be placed at the
 * pointer, the `anchor`: the place of the first of them. The others keep their place from the
 * first, as they do at the pointer: nodes copied side by side are pasted side by side.
 */
export function useGraphEditorClipboard(
  createNodes: (
    nodesOptions: Iterable<NodeCreationOptions>,
    inSameEdit?: undefined,
    target?: CreationTarget,
  ) => void,
  pasteTarget: () => { target: CreationTarget; anchor?: Vec2 | undefined } = () => ({
    target: METHOD_TARGET,
  }),
) {
  /** Copy the content of the specified nodes to the clipboard, in the order provided. */
  async function copyNodesToClipboard(nodes: Node[]): Promise<void> {
    if (nodes.length) await writeClipboard(nodesToClipboardData(nodes))
  }

  /** Read the clipboard and if it contains valid data, create nodes from the content. */
  async function createNodesFromClipboard() {
    const clipboardItems = await window.navigator.clipboard.read({
      // Chromium-based browsers support reading unsanitized HTML data, so we can obtain predictable data for
      // spreadsheet recognition in that case; other browsers, including Firefox (as of v127), do not, and should have
      // their sanitized data included in test cases in `clipboardTestCases.json`.
      unsanitized: ['text/html'],
    })
    const clipboardData = await nodesFromClipboardContent(clipboardItems)
    if (!clipboardData.length) {
      useToast.error().show('No component in clipboard.')
      return
    }
    const firstNodePos = clipboardData[0]!.metadata?.position ?? { x: 0, y: 0 }
    const originPos = new Vec2(firstNodePos.x, firstNodePos.y)
    const { target, anchor } = pasteTarget()
    createNodes(
<<<<<<< origin/develop
      clipboardData.map(
        ({ expression, binding, documentation, metadata, visualizationSettings }) => {
          const pos = metadata?.position
          const relativePos = pos ? new Vec2(pos.x, pos.y).sub(originPos) : new Vec2(0, 0)
          return {
            placement:
              anchor != null ?
                { type: 'fixed', position: anchor.add(relativePos) }
              : { type: 'mouseRelative', posOffset: relativePos },
            expression,
            binding,
            metadata,
            documentation,
            visualizationSettings,
          }
        },
      ),
=======
      clipboardData.map(({ expression, binding, documentation, metadata, imports }) => {
        const pos = metadata?.position
        const relativePos = pos ? new Vec2(pos.x, pos.y).sub(originPos) : new Vec2(0, 0)
        return {
          placement:
            anchor != null ?
              { type: 'fixed', position: anchor.add(relativePos) }
            : { type: 'mouseRelative', posOffset: relativePos },
          expression,
          binding,
          metadata,
          documentation,
          imports,
        }
      }),
>>>>>>> 26c63d4b002e7ff96c6743f208fb5c514d0fc157
      undefined,
      target,
    )
  }

  return {
    copyNodesToClipboard,
    createNodesFromClipboard,
  }
}

// ==========================
// === Clipboard decoding ===
// ==========================

interface ClipboardDecoder<T> {
  mimeType: string
  decode: (blob: Blob, item: ClipboardItem) => Promise<T | undefined>
}

async function decodeClipboard<T>(
  clipboardItems: ClipboardItems,
  decoders: ClipboardDecoder<T>[],
): Promise<IterableIterator<T>> {
  const decodeItem = async (clipboardItem: ClipboardItem) => {
    for (const decoder of decoders) {
      if (clipboardItem.types.includes(decoder.mimeType)) {
        const blob = await clipboardItem.getType(decoder.mimeType)
        const decoded = await decoder.decode(blob, clipboardItem)
        if (decoded) return decoded
      }
    }
  }
  return iter.filterDefined(await Promise.all(clipboardItems.map(decodeItem)))
}

// === Spreadsheet clipboard decoder ===

const spreadsheetDecoder: ClipboardDecoder<CopiedNode[]> = {
  mimeType: 'text/html',
  decode: async (blob, item) => {
    const htmlContent = await blob.text()
    if (!item.types.includes('text/plain')) return
    if (isSpreadsheetTsv(htmlContent)) {
      const textData = await item.getType('text/plain').then((blob) => blob.text())
      const rows = parseTsvData(textData)
      if (rows == null) return
      const expression = tableToEnsoExpression(rows)
      if (expression == null) return
      return [{ expression }]
    }
  },
}

/** @internal */
export function isSpreadsheetTsv(htmlContent: string) {
  // This is a very general criterion that can have some false-positives (e.g. pasting rich text that includes a table).
  // However, due to non-standardized browser HTML sanitization it is difficult to precisely recognize spreadsheet
  // clipboard data. We want to avoid false negatives (even if a browser changes its sanitization), and in case of a
  // false positive the user is pasting data we don't have any good way to handle, so trying to make a Table from it is
  // acceptable.
  return /<table[ >]/i.test(htmlContent)
}

// =========================
// === Clipboard writing ===
// =========================

export type MimeType = 'text/plain' | 'text/html' | typeof ENSO_MIME_TYPE
export type MimeData = Partial<Record<MimeType, string>>

/** Write data to clipboard */
export function writeClipboard(data: MimeData): Promise<void> {
  const dataBlobs = Object.fromEntries(
    Object.entries(data).map(([type, typeData]) => [type, new Blob([typeData], { type })]),
  )
  return window.navigator.clipboard
    .write([new ClipboardItem(dataBlobs)])
    .catch((error: any) => console.error(`Failed to write to clipboard: ${error}`))
}

// === Serializing nodes ===

/**
 * The metadata a copy of a node gets. Where a node was pushed from, and where the user put it among
 * its neighbours, belong to the original: the copy is placed afresh.
 */
export function copiedNodeMetadata<
  T extends { displaced?: unknown; position?: NodePositionMetadata | undefined },
>(metadata: T): Omit<T, 'displaced'> {
  const copy = { ...metadata }
  delete copy.displaced
  if (copy.position) {
    const { x, y, h, w } = copy.position
    copy.position = normalizePosition({ x, y, h, w })
  }
  return copy
}

function nodeStructuredData(node: Node): CopiedNode | undefined {
  return node.type === 'input' ?
      undefined
    : {
        expression: node.innerExpr.code(),
        documentation: nodeDocumentationText(node) || undefined,
        metadata: copiedNodeMetadata(withDrawnPosition(node, node.rootExpr.serializeMetadata())),
        visualizationSettings: visualizationSettingsOf(node.rootExpr),
        ...(node.pattern ? { binding: node.pattern.code() } : {}),
      }
}

/**
 * The metadata of a line of a function frame, with the position it is drawn at: its saved place is
 * relative to its frame (or it has none, being stacked), while a copy is placed by where the copied
 * nodes are drawn, as any node's is. So it is for a node of the method: its saved position may be its
 * home, or that of an older version, which something open pushes it from (`nodePlaces.ts`). A node with
 * no saved position has none in the copy.
 */
function withDrawnPosition<T extends { position?: NodePositionMetadata | undefined }>(
  node: Pick<Node, 'frameHost' | 'position'>,
  metadata: T,
): T {
  if (node.frameHost == null && !metadata.position) return metadata
  if (!node.position.isFinite()) return metadata
  // A scene position: not marked as a place in a frame.
  const { h, w } = metadata.position ?? {}
  const position = normalizePosition({ ...node.position.xy(), h, w })
  return { ...metadata, position }
}

/**
 * The clipboard payload (Enso MIME type only) that pastes the given nodes in the graph editor. Used
 * for content that is not a selection of existing nodes, e.g. documentation examples.
 */
export function clipboardNodeData(nodes: CopiedNode[]): MimeData {
  const clipboardData: ClipboardData = { nodes }
  return { [ENSO_MIME_TYPE]: JSON.stringify(clipboardData) }
}

/** The clipboard payload for copying the given graph nodes: Enso node data plus their code as plain text. */
export function nodesToClipboardData(nodes: Node[]): MimeData {
  return {
    ...clipboardNodeData(nodes.map(nodeStructuredData).filter<CopiedNode>((data) => data != null)),
    'text/plain': nodes.map((node) => node.outerAst.code()).join('\n'),
  }
}
