/** @file Nothing but the graph store writes a node's `position`: every other code asks `editLayout`. */
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'

const SRC = path.resolve(import.meta.dirname, '../../../..')
const SOURCES = new Map(
  readdirSync(SRC, { recursive: true, encoding: 'utf8' })
    .map((file) => file.replaceAll(path.sep, '/'))
    .filter((file) => /\.(?:ts|vue)$/.test(file) && !/__tests__|\.test\.ts$/.test(file))
    .map((file) => [file, readFileSync(path.join(SRC, file), 'utf8')]),
)

/** The ways to write it: a metadata key, metadata given whole, and metadata taken from elsewhere. */
const WRITES = [
  /\.(?:set|delete)\(\s*['"`]position['"`]/,
  /setNodeMetadata\(\s*\{[^}]*\bposition\b/,
  /mutableNodeMetadata\([^)]*\)[?!]?\s*\.(?:set|delete)\(\s*[^'"`\s]/,
]

test('no other source writes a position', () => {
  expect(SOURCES.size).toBeGreaterThan(500)
  const writers = [...SOURCES]
    .filter(([, source]) => WRITES.some((write) => write.test(source)))
    .map(([path]) => path)
  expect(writers).toEqual(['providers/openedProjects/graph/graph.ts'])
})

test('the search finds each way of writing', () => {
  for (const source of [
    "metadata.set('position', { x, y })",
    "metadata?.set(\n  'position',\n  place)",
    'rhs.setNodeMetadata({ colorOverride, position: position.xy() })',
    'ast.mutableNodeMetadata().set(key, value)',
  ])
    expect(
      WRITES.some((write) => write.test(source)),
      source,
    ).toBe(true)
})
