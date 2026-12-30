import { expect, test } from 'vitest'
import * as Ast from 'ydoc-shared/ast'
import type { ExternalId } from 'ydoc-shared/yjsModel'
import * as Y from 'yjs'
import { applyDocumentUpdates, applyNodeMetadataFromFile, nodeMetadataToFile } from '../edits'
import { tryParseMetadataOrFallback } from '../fileFormat'

const NODE_A = '0a68d440-a0b5-4d6e-ad08-4fb7532a69ce'
const NODE_B = '235c06eb-7293-4675-8d18-1396cc74af6f'

function parseIde(ide: unknown) {
  return tryParseMetadataOrFallback(JSON.stringify({ ide })).ide
}

function expression() {
  return Ast.parseExpression('a + 1', Ast.MutableModule.Transient())!
}

test('cachedAppearance is read from the file', () => {
  const ide = parseIde({
    node: {
      [NODE_A]: {
        position: { vector: [1, 2] },
        cachedAppearance: { color: '#4a7fb0', icon: 'table' },
      },
    },
  })
  expect(ide.node[NODE_A]?.cachedAppearance).toEqual({
    color: '#4a7fb0',
    icon: 'table',
  })
})

test("a malformed cachedAppearance drops only that node's cache", () => {
  const ide = parseIde({
    node: {
      [NODE_A]: {
        position: { vector: [1, 2] },
        colorOverride: '#ff0000',
        cachedAppearance: { color: 42 },
      },
      [NODE_B]: {
        position: { vector: [3, 4] },
        cachedAppearance: { icon: 'table' },
      },
    },
  })
  expect(ide.node[NODE_A]).toEqual({
    position: { vector: [1, 2] },
    colorOverride: '#ff0000',
  })
  expect(ide.node[NODE_B]?.cachedAppearance).toEqual({ icon: 'table' })
})

test('an overlong cached colour is dropped', () => {
  const ide = parseIde({
    node: {
      [NODE_A]: {
        position: { vector: [1, 2] },
        cachedAppearance: { color: 'x'.repeat(65) },
      },
    },
  })
  expect(ide.node[NODE_A]?.cachedAppearance).toBeUndefined()
  expect(ide.node[NODE_A]?.position).toEqual({ vector: [1, 2] })
})

test('saving a node without a cache writes no cachedAppearance key', () => {
  const expr = expression()
  expr.setNodeMetadata({ position: { x: 10, y: -20 } })
  expect(JSON.stringify(nodeMetadataToFile(expr.nodeMetadata))).toBe(
    '{"position":{"vector":[10,20]}}',
  )
})

test('saving a node with a cache writes it after the existing fields', () => {
  const expr = expression()
  expr.setNodeMetadata({
    position: { x: 10, y: -20 },
    colorOverride: '#ff0000',
    cachedAppearance: { color: '#4a7fb0', icon: 'table' },
  })
  expect(JSON.stringify(nodeMetadataToFile(expr.nodeMetadata))).toBe(
    '{"position":{"vector":[10,20]},"colorOverride":"#ff0000",' +
      '"cachedAppearance":{"color":"#4a7fb0","icon":"table"}}',
  )
})

test('a node without a position is not saved', () => {
  const expr = expression()
  expr.setNodeMetadata({ cachedAppearance: { color: '#4a7fb0' } })
  expect(nodeMetadataToFile(expr.nodeMetadata)).toBeUndefined()
})

test('file -> Yjs -> file round-trips the cache', () => {
  const entry = parseIde({
    node: {
      [NODE_A]: {
        position: { vector: [10, 20] },
        cachedAppearance: { color: '#4a7fb0', icon: 'table' },
      },
    },
  }).node[NODE_A]!
  const expr = expression()
  applyNodeMetadataFromFile(expr.mutableNodeMetadata(), entry)
  expect(expr.nodeMetadata.get('cachedAppearance')).toEqual({
    color: '#4a7fb0',
    icon: 'table',
  })
  expect(JSON.stringify(nodeMetadataToFile(expr.nodeMetadata))).toBe(
    '{"position":{"vector":[10,20]},"cachedAppearance":{"color":"#4a7fb0","icon":"table"}}',
  )
})

test('loading an unchanged cache does not rewrite it', () => {
  const entry = parseIde({
    node: {
      [NODE_A]: {
        position: { vector: [10, 20] },
        cachedAppearance: { icon: 'table' },
      },
    },
  }).node[NODE_A]!
  const expr = expression()
  applyNodeMetadataFromFile(expr.mutableNodeMetadata(), entry)
  const stored = expr.nodeMetadata.get('cachedAppearance')
  applyNodeMetadataFromFile(expr.mutableNodeMetadata(), entry)
  expect(expr.nodeMetadata.get('cachedAppearance')).toBe(stored)
})

test('loading a file without a cache clears a stale one', () => {
  const entry = parseIde({
    node: { [NODE_A]: { position: { vector: [10, 20] } } },
  }).node[NODE_A]!
  const expr = expression()
  expr.setNodeMetadata({ cachedAppearance: { icon: 'table' } })
  applyNodeMetadataFromFile(expr.mutableNodeMetadata(), entry)
  expect(expr.nodeMetadata.get('cachedAppearance')).toBeUndefined()
})

test('displaced survives a save and a load', () => {
  const displaced: Ast.NodeDisplacementMetadata = {
    home: { x: 10, y: 52 },
    at: { x: 10, y: 202 },
    by: [{ id: NODE_A as ExternalId, gap: 20, dir: 'down' }],
    under: [NODE_B as ExternalId],
  }
  const saved = expression()
  saved.mutableNodeMetadata().set('position', { x: 10, y: 202 })
  saved.mutableNodeMetadata().set('displaced', displaced)
  const file = nodeMetadataToFile(saved.nodeMetadata)
  // The file's y axis points up, as for `position`.
  expect(file?.displaced).toEqual({
    home: [10, -52],
    at: [10, -202],
    by: [{ id: NODE_A, gap: 20, dir: 'down' }],
    under: [NODE_B],
  })
  const parsed = parseIde({
    node: { [NODE_A]: JSON.parse(JSON.stringify(file)) },
  }).node[NODE_A]!
  const loaded = expression()
  applyNodeMetadataFromFile(loaded.mutableNodeMetadata(), parsed)
  expect(loaded.nodeMetadata.get('displaced')).toEqual(displaced)
})

test('a node without displaced saves no such key', () => {
  const saved = expression()
  saved.mutableNodeMetadata().set('position', { x: 1, y: 2 })
  expect(JSON.parse(JSON.stringify(nodeMetadataToFile(saved.nodeMetadata)))).toEqual({
    position: { vector: [1, -2] },
  })
})

test('a malformed displaced drops only that field', () => {
  const ide = parseIde({
    node: {
      [NODE_A]: {
        position: { vector: [1, 2] },
        colorOverride: '#ff0000',
        displaced: { home: 'x' },
      },
    },
  })
  expect(ide.node[NODE_A]).toEqual({
    position: { vector: [1, 2] },
    colorOverride: '#ff0000',
  })
})

test('loading a file without displaced clears a field the document had', () => {
  const ast = expression()
  ast.mutableNodeMetadata().set('displaced', {
    home: { x: 0, y: 0 },
    at: { x: 0, y: 10 },
    by: [],
  })
  applyNodeMetadataFromFile(
    ast.mutableNodeMetadata(),
    parseIde({ node: { [NODE_A]: { position: { vector: [0, -10] } } } }).node[NODE_A]!,
  )
  expect(ast.nodeMetadata.get('displaced')).toBeUndefined()
})

test('a function frame survives a save and a load', () => {
  const saved = expression()
  saved.mutableNodeMetadata().set('position', { x: 1, y: 2 })
  saved.mutableNodeMetadata().set('frame', { open: true, call: 3 })
  const file = nodeMetadataToFile(saved.nodeMetadata)
  expect(file?.frame).toEqual({ open: true, call: 3 })
  const parsed = parseIde({ node: { [NODE_A]: JSON.parse(JSON.stringify(file)) } }).node[NODE_A]!
  const loaded = expression()
  applyNodeMetadataFromFile(loaded.mutableNodeMetadata(), parsed)
  expect(loaded.nodeMetadata.get('frame')).toEqual({ open: true, call: 3 })
  // Loading a file without it clears it.
  applyNodeMetadataFromFile(
    loaded.mutableNodeMetadata(),
    parseIde({ node: { [NODE_A]: { position: { vector: [1, -2] } } } }).node[NODE_A]!,
  )
  expect(loaded.nodeMetadata.get('frame')).toBeUndefined()
})

test('a malformed frame drops only that field', () => {
  const ide = parseIde({
    node: { [NODE_A]: { position: { vector: [1, 2] }, frame: { open: 'yes', call: 0 } } },
  })
  expect(ide.node[NODE_A]).toEqual({ position: { vector: [1, 2] } })
})

test('the open flag and the call of a frame are saved apart, and the old shape is still read', () => {
  const saved = expression()
  saved.mutableNodeMetadata().set('position', { x: 1, y: 2 })
  saved.mutableNodeMetadata().set('frame', { open: true })
  saved.mutableNodeMetadata().set('frameCall', 4)
  const file = nodeMetadataToFile(saved.nodeMetadata)
  expect(file?.frame).toEqual({ open: true })
  expect(file?.frameCall).toBe(4)
  const parsed = parseIde({ node: { [NODE_A]: JSON.parse(JSON.stringify(file)) } }).node[NODE_A]!
  const loaded = expression()
  applyNodeMetadataFromFile(loaded.mutableNodeMetadata(), parsed)
  expect(loaded.nodeMetadata.get('frame')).toEqual({ open: true })
  expect(loaded.nodeMetadata.get('frameCall')).toBe(4)
  // Loading a file without the call clears it.
  applyNodeMetadataFromFile(
    loaded.mutableNodeMetadata(),
    parseIde({ node: { [NODE_A]: { frame: { open: true, call: 2 } } } }).node[NODE_A]!,
  )
  expect(loaded.nodeMetadata.get('frameCall')).toBeUndefined()
  expect(loaded.nodeMetadata.get('frame')).toEqual({ open: true, call: 2 })
})

test("a step through a frame's calls is a metadata-only edit: nothing for the engine to execute", () => {
  const ydoc = new Y.Doc()
  const mod = new Ast.MutableModule(ydoc)
  mod.syncToCode('main =\n    result = prices.map item-> item * 2\n')
  const updates: Ast.ModuleUpdate[] = []
  mod.observe((update) => updates.push(update))
  let host: Ast.MutableAst | undefined
  Ast.visitRecursive(mod.root()!, (ast) => {
    if (ast.code() === 'prices.map item-> item * 2') host = ast as Ast.MutableAst
  })
  host!.mutableNodeMetadata().set('frame', { open: true })
  host!.mutableNodeMetadata().set('frameCall', 2)
  updates.length = 0
  mod.transact(() => host!.mutableNodeMetadata().set('frameCall', 3))
  expect(updates).toHaveLength(1)
  const { code } = Ast.printWithSpans(mod.root()!)
  const applied = applyDocumentUpdates(
    { ydoc } as never,
    { code, idMapJson: '[]', metadataJson: '{}' },
    updates[0]!,
  )
  // The file's metadata changes; the code and the id map do not, so the edit executes nothing
  // (\`execute = newCode != null || newIdMap != null\` in the ydoc server).
  expect(applied.newMetadata).toBeDefined()
  expect(applied.newCode).toBeUndefined()
  expect(applied.newIdMap).toBeUndefined()
})

test('the size the user gave a frame is saved, read back, and a malformed one is dropped', () => {
  const saved = expression()
  saved.mutableNodeMetadata().set('position', { x: 1, y: 2 })
  saved.mutableNodeMetadata().set('frameSize', { width: 420, height: 300 })
  const file = nodeMetadataToFile(saved.nodeMetadata)
  expect(file?.frameSize).toEqual({ width: 420, height: 300 })
  const parsed = parseIde({ node: { [NODE_A]: JSON.parse(JSON.stringify(file)) } }).node[NODE_A]!
  const loaded = expression()
  applyNodeMetadataFromFile(loaded.mutableNodeMetadata(), parsed)
  expect(loaded.nodeMetadata.get('frameSize')).toEqual({ width: 420, height: 300 })
  // Loading a file without it clears it.
  applyNodeMetadataFromFile(
    loaded.mutableNodeMetadata(),
    parseIde({ node: { [NODE_A]: { position: { vector: [1, -2] } } } }).node[NODE_A]!,
  )
  expect(loaded.nodeMetadata.get('frameSize')).toBeUndefined()
  const bad = parseIde({
    node: { [NODE_A]: { position: { vector: [1, 2] }, frameSize: { width: -4, height: 'x' } } },
  })
  expect(bad.node[NODE_A]).toEqual({ position: { vector: [1, 2] } })
  const huge = parseIde({
    node: { [NODE_A]: { position: { vector: [1, 2] }, frameSize: { width: 1e9, height: 300 } } },
  })
  expect(huge.node[NODE_A]).toEqual({ position: { vector: [1, 2] } })
})

test('a place in a function frame is saved marked as one; a scene position keeps its bytes', () => {
  const expr = expression()
  expr.setNodeMetadata({ position: { x: 64, y: 132, inFrame: true } })
  expect(JSON.stringify(nodeMetadataToFile(expr.nodeMetadata))).toBe(
    '{"position":{"vector":[64,-132],"inFrame":true}}',
  )
  const scene = expression()
  scene.setNodeMetadata({ position: { x: 10, y: -20 } })
  expect(JSON.stringify(nodeMetadataToFile(scene.nodeMetadata))).toBe(
    '{"position":{"vector":[10,20]}}',
  )
})

test('file -> Yjs -> file round-trips a place in a frame, and a scene position stays unmarked', () => {
  const ide = parseIde({
    node: {
      [NODE_A]: { position: { vector: [64, -132], inFrame: true } },
      [NODE_B]: { position: { vector: [10, 20] } },
    },
  })
  const place = expression()
  applyNodeMetadataFromFile(place.mutableNodeMetadata(), ide.node[NODE_A]!)
  expect(place.nodeMetadata.get('position')).toEqual({ x: 64, y: 132, inFrame: true })
  expect(JSON.stringify(nodeMetadataToFile(place.nodeMetadata))).toBe(
    '{"position":{"vector":[64,-132],"inFrame":true}}',
  )
  const scene = expression()
  applyNodeMetadataFromFile(scene.mutableNodeMetadata(), ide.node[NODE_B]!)
  expect(scene.nodeMetadata.get('position')).toEqual({ x: 10, y: -20 })
  expect(JSON.stringify(nodeMetadataToFile(scene.nodeMetadata))).toBe(
    '{"position":{"vector":[10,20]}}',
  )
})

test('loading a file whose position lost or gained the frame marker updates it', () => {
  const ide = parseIde({ node: { [NODE_A]: { position: { vector: [64, -132] } } } })
  const expr = expression()
  expr.setNodeMetadata({ position: { x: 64, y: 132, inFrame: true } })
  applyNodeMetadataFromFile(expr.mutableNodeMetadata(), ide.node[NODE_A]!)
  expect(expr.nodeMetadata.get('position')).toEqual({ x: 64, y: 132 })
})

test('a malformed frame marker drops only the marker', () => {
  const ide = parseIde({ node: { [NODE_A]: { position: { vector: [1, 2], inFrame: 'yes' } } } })
  expect(ide.node[NODE_A]?.position.vector).toEqual([1, 2])
  expect(ide.node[NODE_A]?.position.inFrame).toBeUndefined()
})

test('argument rows survive a save and a load', () => {
  const saved = expression()
  saved.setNodeMetadata({ position: { x: 1, y: 2 }, displayMode: 'collapsed', argumentRows: true })
  const file = JSON.stringify(nodeMetadataToFile(saved.nodeMetadata))
  expect(file).toBe('{"position":{"vector":[1,-2]},"displayMode":"collapsed","argumentRows":true}')
  const parsed = parseIde({ node: { [NODE_A]: JSON.parse(file) } }).node[NODE_A]!
  const loaded = expression()
  applyNodeMetadataFromFile(loaded.mutableNodeMetadata(), parsed)
  expect(loaded.nodeMetadata.get('argumentRows')).toBe(true)
  // Loading a file without it clears it.
  applyNodeMetadataFromFile(
    loaded.mutableNodeMetadata(),
    parseIde({ node: { [NODE_A]: { position: { vector: [1, -2] } } } }).node[NODE_A]!,
  )
  expect(loaded.nodeMetadata.get('argumentRows')).toBeUndefined()
})

test('a node without argument rows saves no such key', () => {
  const saved = expression()
  saved.setNodeMetadata({ position: { x: 1, y: 2 } })
  expect(JSON.stringify(nodeMetadataToFile(saved.nodeMetadata))).toBe(
    '{"position":{"vector":[1,-2]}}',
  )
})

test('malformed argument rows drop only that field', () => {
  const ide = parseIde({
    node: {
      [NODE_A]: { position: { vector: [1, 2] }, colorOverride: '#ff0000', argumentRows: 'yes' },
    },
  })
  expect(ide.node[NODE_A]).toEqual({ position: { vector: [1, 2] }, colorOverride: '#ff0000' })
})
