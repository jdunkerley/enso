import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from 'vitest'
import { mergeOutsideChange } from '../outsideChange'
import { mergeFiles } from './sessionTestKit'

/** Shared with `OutsideChangeSpec` in the Language Server: the two merges must stay alike. */
const CASES: {
  name: string
  base: string
  file: string
  ours: string
  merged: string
  maxPairs?: number
}[] = JSON.parse(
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
  test.each(CASES)('$name', ({ base, file, ours, merged, maxPairs }) => {
    expect(mergeFiles(base, file, ours, maxPairs)).toBe(merged)
  })

  test('a long file, with changes far apart on both sides', () => {
    const base = Array.from({ length: 2105 }, (_, i) => (i % 5 ? `    line ${i}` : ''))
    const theirs = new Map([
      [1, ['theirs 1']],
      [1001, []],
      [2103, ['theirs 2']],
    ])
    const ours = new Map([
      [2, ['ours 1']],
      [503, []],
      [2102, ['ours 2']],
    ])
    const change = (changes: Map<number, string[]>) =>
      base.flatMap((line, i) => changes.get(i) ?? line).join('\n')
    expect(mergeOutsideChange(base.join('\n'), change(theirs), change(ours))).toBe(
      change(new Map([...theirs, ...ours])),
    )
  })

  test('very many lines added at one place', () => {
    const added = Array.from({ length: 200_000 }, (_, i) => `line ${i}`)
    const theirs = ['a', ...added, 'b'].join('\n')
    expect(mergeOutsideChange('a\nb', theirs, 'a\nb\nc')).toBe(`${theirs}\nc`)
  })

  test('a long file of a few lines over and over', () => {
    const base = Array.from({ length: 5000 }, (_, i) => `    line ${i % 8}`)
    const change = (changes: Record<number, string[]>) =>
      base.flatMap((line, i) => changes[i] ?? line).join('\n')
    const theirs = { 0: ['theirs 1', base[0]!], 4990: ['theirs 2'] }
    const ours = { 3: ['ours 1'], 4980: ['ours 2', base[4980]!] }
    expect(mergeOutsideChange(base.join('\n'), change(theirs), change(ours))).toBe(
      change({ ...theirs, ...ours }),
    )
  })

  test.each([undefined, 2])(
    'no line is lost, and none that one side removed stays (%s)',
    (maxPairs) => {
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
          maxPairs,
        ).split('\n')
        const expected = [
          ...base.filter((line) => theirs.lines.includes(line) && ours.lines.includes(line)),
          ...theirs.added,
          ...ours.added,
        ]
        expect(merged.filter((line) => line !== '').sort()).toEqual(expected.sort())
      }
    },
  )
})
