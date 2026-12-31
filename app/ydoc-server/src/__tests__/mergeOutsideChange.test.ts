import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from 'vitest'
import { mergeOutsideChange } from '../outsideChange'

/** Shared with `OutsideChangeSpec` in the Language Server: the two merges must stay alike. */
const CASES: { name: string; base: string; file: string; ours: string; merged: string }[] =
  JSON.parse(
    readFileSync(
      fileURLToPath(
        new URL(
          '../../../../engine/language-server/src/test/resources/org/enso/languageserver/text/outside-change-cases.json',
          import.meta.url,
        ),
      ),
      'utf8',
    ),
  )

describe('mergeOutsideChange', () => {
  test.each(CASES)('$name', ({ base, file, ours, merged }) => {
    expect(mergeOutsideChange(base, file, ours)).toBe(merged)
  })

  test('no line that either side added is lost, and none that one removed stays', () => {
    // A small deterministic generator: the same texts in every run.
    let seed = 7
    const random = (below: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648
      return seed % below
    }
    for (let round = 0; round < 500; round++) {
      const base = Array.from({ length: random(8) }, (_, i) => `base ${i}`)
      const change = (side: string) => {
        const lines = base.filter(() => random(4) > 0)
        const added = Array.from({ length: random(4) }, (_, i) => `${side} ${i}`)
        for (const line of added) lines.splice(random(lines.length + 1), 0, line)
        return { lines, added }
      }
      const theirs = change('theirs')
      const ours = change('ours')
      const merged = mergeOutsideChange(
        base.join('\n'),
        theirs.lines.join('\n'),
        ours.lines.join('\n'),
      ).split('\n')
      const expected = [
        ...base.filter((line) => theirs.lines.includes(line) && ours.lines.includes(line)),
        ...theirs.added,
        ...ours.added,
      ]
      expect(merged.filter((line) => line !== '').sort()).toEqual(expected.sort())
    }
  })
})
