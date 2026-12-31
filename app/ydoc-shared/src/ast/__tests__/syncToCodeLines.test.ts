/** @file Which node each line is after a text edit: identities and node state across `syncToCode`. */
import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { LOWEST_EDIT_CLIENT_ID } from '../../clientIds'
import { assert } from '../../util/assert'
import { SourceRange, SourceRangeEdit } from '../../util/data/text'
import { spanMapToIdMap } from '../idMap'
import { MutableModule } from '../mutableModule'
import { parseModule, setExternalIds } from '../parse'
import { printWithSpans } from '../print'
import { type Ast, App, Assignment, BodyBlock, ExpressionStatement, visitRecursive } from '../tree'

type Line = Assignment | ExpressionStatement

/** The lines that are nodes, in the order of the text, those of functions' bodies included. */
function nodeLines(root: Ast | undefined) {
  assert(root != null)
  const lines: Line[] = []
  visitRecursive(root, (ast) => {
    if (ast instanceof Assignment || ast instanceof ExpressionStatement) lines.push(ast)
    return true
  })
  return lines
}

/** The code of a line, without its documentation and without the body of a function it ends in. */
function label(line: Line) {
  const name = line instanceof Assignment ? `${line.pattern.code()} = ` : ''
  return name + line.expression.code().split('\n')[0]
}

const method = (lines: string) => `main =\n    first = 0\n    ${lines}\n    last\n`

/**
 * Edit `before` with `apply`, and return for every line after it `<old line> => <new line>`; a line
 * that is a new node has `new` for its old line. The second of two equal old lines is
 * `<old line>#2`.
 */
function identities(before: string, after: string, apply: (edit: MutableModule) => void) {
  const root = parseModule(before)
  const edit = root.module.edit()
  const names = new Map<string, string>()
  const seen = new Map<string, number>()
  const lines = nodeLines(edit.root())
  lines.forEach((line, i) => {
    const code = label(line)
    const nth = (seen.get(code) ?? 0) + 1
    seen.set(code, nth)
    names.set(line.expression.externalId, nth === 1 ? code : `${code}#${nth}`)
    edit
      .getVersion(line.expression)
      .mutableNodeMetadata()
      .set('position', { x: i + 1, y: 0 })
  })
  const positions = new Map(
    lines.map((line, i) => [names.get(line.expression.externalId)!, i + 1] as const),
  )
  apply(edit)
  const afterRoot = edit.root()!
  expect(afterRoot.code()).toBe(after)
  const externalIds = new Set<string>()
  visitRecursive(afterRoot, (ast) => {
    expect(externalIds.has(ast.externalId)).toBe(false)
    externalIds.add(ast.externalId)
    return true
  })
  return nodeLines(afterRoot).map((line) => {
    const name = names.get(line.expression.externalId)
    const position = line.expression.nodeMetadata.get('position')
    // The node state goes with the identity, to no other line.
    expect(position?.x).toBe(name == null ? undefined : positions.get(name))
    return `${name ?? 'new'} => ${label(line)}`
  })
}

/** The lines of {@link method} after `before` is replaced by `after`, the edits found by a diff. */
function byDiff(before: string, after: string) {
  return withoutSurroundings(
    identities(method(before), method(after), (edit) => edit.syncToCode(method(after))),
  )
}

/** As {@link byDiff}, for the given replacements, as the code editor makes them. */
function byEdits(before: string, after: string, ...replacements: [from: string, to: string][]) {
  const code = method(before)
  let at = code.indexOf(before)
  const edits = replacements.map(([from, to]) => {
    const start = code.indexOf(from, at)
    assert(start >= 0)
    at = start + from.length
    return SourceRangeEdit.replace(SourceRange.unsafeFromBounds(start, at), to)
  })
  return withoutSurroundings(identities(code, method(after), (edit) => edit.applyTextEdits(edits)))
}

/** Without the two lines around the edited ones, which every edit leaves as they were. */
function withoutSurroundings(lines: string[]) {
  expect(lines[0]).toBe('first = 0 => first = 0')
  expect(lines.at(-1)).toBe('last => last')
  return lines.slice(1, -1)
}

describe('A line without a name keeps its identity and node state', () => {
  test.each([
    { edit: 'inside a word', before: 'rate * 3', after: 'rato * 3' },
    { edit: 'its first letter', before: 'rate * 3', after: 'late * 3' },
    { edit: 'a letter added before it', before: 'rate * 3', after: 'prate * 3' },
    { edit: 'its last token', before: 'foo 1', after: 'foo 2' },
    { edit: 'an argument added', before: 'foo 1', after: 'foo 1 2' },
    { edit: 'an argument deleted', before: 'foo 1 2', after: 'foo 1' },
    { edit: 'a name given an argument', before: 'foo', after: 'foo 1' },
    { edit: 'only the name left', before: 'foo 1', after: 'foo' },
    { edit: 'a name changed', before: 'rate', after: 'rato' },
    { edit: 'put in parentheses', before: 'foo 1', after: '(foo 1)' },
    { edit: 'taken out of parentheses', before: '(foo 1)', after: 'foo 1' },
    { edit: 'an operand added before it', before: 'foo 1', after: 'x + foo 1' },
    { edit: 'documented, edited', before: '## doc\n    foo 1', after: '## doc\n    foe 1' },
    { edit: 'documented, wrapped', before: '## doc\n    foo 1', after: '## doc\n    (foo 1)' },
    { edit: 'documentation added', before: 'foo 1', after: '## doc\n    foo 1' },
    { edit: 'documentation deleted', before: '## doc\n    foo 1', after: 'foo 1' },
  ])('$edit', ({ before, after }) => {
    const line = (code: string) => code.replace('## doc\n    ', '')
    expect(byDiff(before, after)).toEqual([`${line(before)} => ${line(after)}`])
  })

  test('its statement is the same tree too', () => {
    const root = parseModule(method('rate * 3'))
    const edit = root.module.edit()
    const before = nodeLines(edit.root())[1]!
    edit.syncToCode(method('rato * 3'))
    const after = nodeLines(edit.root())[1]!
    expect(after.code()).toBe('rato * 3')
    expect(after.id).toBe(before.id)
    expect(after.externalId).toBe(before.externalId)
    expect(after.expression.id).toBe(before.expression.id)
  })

  test('its state is the one of the metadata source', () => {
    const root = parseModule(method('foo 1'))
    const source = root.module.edit()
    const fork = source.edit()
    const line = nodeLines(source.root())[1]!
    source.getVersion(line.expression).mutableNodeMetadata().set('position', { x: 7, y: 8 })
    const start = method('foo 1').indexOf('foo')
    fork.applyTextEdits(
      [SourceRangeEdit.replace(SourceRange.unsafeFromBounds(start, start + 1), 'g')],
      source,
    )
    const after = nodeLines(fork.root())[1]!
    expect(after.code()).toBe('goo 1')
    expect(after.expression.externalId).toBe(line.expression.externalId)
    expect(after.expression.nodeMetadata.get('position')).toEqual({ x: 7, y: 8 })
  })
})

describe('Lines without a name are not taken for one another', () => {
  test('two lines edited at once', () =>
    expect(byDiff('rate * 3\n    price * 4', 'rato * 3\n    price * 5')).toEqual([
      'rate * 3 => rato * 3',
      'price * 4 => price * 5',
    ]))

  test('split: the first part is the line, whichever part holds more of it', () => {
    expect(byDiff('foo 1 bar', 'foo 1\n    bar')).toEqual(['foo 1 bar => foo 1', 'new => bar'])
    expect(byDiff('foo bar 1 2', 'foo\n    bar 1 2')).toEqual([
      'foo bar 1 2 => foo',
      'new => bar 1 2',
    ])
  })

  test('split by a line typed before it: the line is where its code is', () =>
    expect(byEdits('rate * 3', 'x\n    ate * 3', ['r', 'x\n    '])).toEqual([
      'new => x',
      'rate * 3 => ate * 3',
    ]))

  test('merged: the new line is neither of the two', () => {
    expect(byDiff('foo 1\n    bar 2', 'foo 1 bar 2')).toEqual(['new => foo 1 bar 2'])
    expect(byEdits('foo 1\n    bar 2', 'foo 2', ['1\n    bar ', ''])).toEqual(['new => foo 2'])
  })

  test('merged with a line that has a name', () =>
    expect(byEdits('foo 1\n    x = bar 2', 'foo bar 2', ['1\n    x = ', ''])).toEqual([
      'new => foo bar 2',
    ]))

  test('reordered', () => {
    expect(byDiff('foo 1\n    bar 2', 'bar 2\n    foo 1')).toEqual([
      'bar 2 => bar 2',
      'foo 1 => foo 1',
    ])
    // Lines so alike that a diff finds each edited into the other.
    expect(byDiff('foo 1 x\n    foz 2 x', 'foz 2 x\n    foo 1 x')).toEqual([
      'foz 2 x => foz 2 x',
      'foo 1 x => foo 1 x',
    ])
  })

  test('reordered, and one of them edited: the edited one is at most itself', () => {
    const [moved, edited] = byDiff('foo 1 x\n    foz 2 x', 'foz 2 x\n    foo 3 x')
    expect(moved).toBe('foz 2 x => foz 2 x')
    expect(['foo 1 x => foo 3 x', 'new => foo 3 x']).toContain(edited)
  })

  test('a line deleted next to an edited one', () => {
    expect(byEdits('foo 1\n    bar 2', 'bar 3', ['foo 1\n    ', ''], ['2', '3'])).toEqual([
      'bar 2 => bar 3',
    ])
    expect(byEdits('foo 1\n    bar 2', 'foo 3', ['1', '3'], ['\n    bar 2', ''])).toEqual([
      'foo 1 => foo 3',
    ])
    expect(byDiff('rate * 3\n    price * 4', 'price * 5')).toEqual(['price * 4 => price * 5'])
  })

  test('a line deleted next to an edited one, the diff keeping some of each: neither', () =>
    expect(byDiff('foo 1\n    bar 2', 'bor 2')).not.toContain('foo 1 => bor 2'))

  test('a line gone beside an edited one with more than half of its code kept: spaces do not count', () =>
    expect(
      byEdits('foo      1 2\n    bar 2', 'foo      8 9', ['1 2', '8 9'], ['\n    bar 2', '']),
    ).toEqual(['foo      1 2 => foo      8 9']))

  test('a line gone beside an edited one with half of its code kept: the letter s counts', () =>
    expect(byEdits('foo sss\n    bar 2', 'foo sts', ['sss', 'sts'], ['\n    bar 2', ''])).toEqual([
      'new => foo sts',
    ]))

  test('a line inserted above an edited one that starts as it does: a diff cannot tell which', () => {
    expect(byDiff('data.sort 1', 'data.filter 5\n    data.sort 2')).toEqual([
      'new => data.filter 5',
      'new => data.sort 2',
    ])
    expect(byDiff('data.sort 1', 'data.filter 5\n    x = data.sort 2')[0]).toBe(
      'new => data.filter 5',
    )
    expect(byDiff('xs.map i->\n        i + 1', 'xs.length\n    xs.map i->\n        i + 2')[0]).toBe(
      'new => xs.length',
    )
  })

  test('one of two like lines deleted, the other edited: a diff cannot tell which', () => {
    expect(byDiff('foo 1\n    foo 1', 'foo 3')).toEqual(['new => foo 3'])
    expect(byDiff('foo\n    foo c->\n        bar 2', 'zoo')).toEqual(['new => zoo'])
  })

  test('a line added next to an edited one', () => {
    expect(byEdits('foo 1', 'bar 2\n    foo 3', ['foo 1', 'bar 2\n    foo 3'])).toEqual([
      'new => bar 2',
      'new => foo 3',
    ])
    expect(byEdits('foo 1', 'bar 2\n    foo 3', ['', 'bar 2\n    '], ['1', '3'])).toEqual([
      'new => bar 2',
      'foo 1 => foo 3',
    ])
  })

  test('one of two identical lines edited', () => {
    expect(byDiff('foo 1\n    foo 1', 'foo 1\n    foo 2')).toEqual([
      'foo 1 => foo 1',
      'foo 1#2 => foo 2',
    ])
    expect(byDiff('foo 1\n    foo 1', 'foo 2\n    foo 1')).toEqual([
      'foo 1 => foo 2',
      'foo 1#2 => foo 1',
    ])
    expect(byDiff('foo 1\n    foo 1', 'foo 1\n    (foo 1)')).toEqual([
      'foo 1 => foo 1',
      'foo 1#2 => (foo 1)',
    ])
  })

  test('one of three identical lines deleted', () =>
    expect(byEdits('foo 1\n    foo 1\n    foo 1', 'foo 1\n    foo 1', ['foo 1\n    ', ''])).toEqual(
      ['foo 1#2 => foo 1', 'foo 1#3 => foo 1'],
    ))

  test('all of a line replaced: another node', () =>
    expect(byEdits('foo 1', 'bar 2', ['foo 1', 'bar 2'])).toEqual(['new => bar 2']))
})

describe('A line given a name, or its name deleted', () => {
  test('keeps its identity with its expression', () => {
    expect(byDiff('foo 1', 'x = foo 1')).toEqual(['foo 1 => x = foo 1'])
    expect(byDiff('x = foo 1', 'foo 1')).toEqual(['x = foo 1 => foo 1'])
  })

  test('does not give it to an edited line beside it', () => {
    expect(byDiff('foo 1\n    bar 2', 'x = foo 1\n    bar 3')).toEqual([
      'foo 1 => x = foo 1',
      'bar 2 => bar 3',
    ])
    expect(byDiff('x = foo 1\n    bar 2', 'foo 1\n    bar 3')).toEqual([
      'x = foo 1 => foo 1',
      'bar 2 => bar 3',
    ])
  })

  test('its expression moved to a line of another name', () =>
    expect(
      byEdits('foo 1\n    x = bar 2', 'foo 3\n    x = foo 1', ['1', '3'], ['bar 2', 'foo 1']),
    ).not.toContain('foo 1 => foo 3'))
})

// A line that ends in a function with a body is the host of the lines in it.
const hosting = (host: string, ...body: string[]) =>
  [`${host}xs.map i->`, 'd = i + 1', ...body].join('\n        ')

describe('Lines of nested blocks', () => {
  test('a line of a function’s body edited: it and its host keep their identities', () =>
    expect(byDiff(hosting('', 'd * 2'), hosting('', 'd * 3'))).toEqual([
      'xs.map i-> => xs.map i->',
      'd = i + 1 => d = i + 1',
      'd * 2 => d * 3',
    ]))

  test('the host edited with a line of its body', () =>
    expect(byDiff(hosting('', 'd * 2'), hosting('', 'd * 3').replace('xs.map', 'ys.map'))).toEqual([
      'xs.map i-> => ys.map i->',
      'd = i + 1 => d = i + 1',
      'd * 2 => d * 3',
    ]))

  test.each([
    ['xs.map x->', 'xs.map y->', 'y + 1', 'y + 2'],
    ['if a then', 'if b then', 'c 1', 'c 2'],
    ['if a then', 'if b then', 'if c then d', 'if e then d'],
  ])('a line edited in the body of %s, which holds %s', (outer, inner, line, edited) => {
    const code = (inner: string, line: string) =>
      [outer, `        ${inner}`, `            ${line}`].join('\n')
    const typed = inner.replace(/[yb]/, 'z')
    expect(byDiff(code(inner, line), code(inner, edited))).toEqual([
      `${outer} => ${outer}`,
      `${inner} => ${inner}`,
      `${line} => ${edited}`,
    ])
    // The line that starts as its host does.
    expect(byDiff(code(inner, line), code(typed, line))).toEqual([
      `${outer} => ${outer}`,
      `${inner} => ${typed}`,
      `${line} => ${line}`,
    ])
  })

  test('lines that start with no word are not alike', () => {
    expect(byDiff('[1, 2].map i->\n        -1', '[1, 2].map i->\n        -2')).toEqual([
      '[1, 2].map i-> => [1, 2].map i->',
      '-1 => -2',
    ])
    expect(byEdits('[1, 2, 3]\n    "abc"', '[1, 2, 4]', ['3', '4'], ['\n    "abc"', ''])).toEqual([
      '[1, 2, 3] => [1, 2, 4]',
    ])
  })

  test('equal lines of the method and of the body, the one of the body edited', () =>
    expect(
      byDiff(`foo 1\n    ${hosting('r = ', 'foo 1')}`, `foo 1\n    ${hosting('r = ', 'foo 2')}`),
    ).toEqual([
      'foo 1 => foo 1',
      'r = xs.map i-> => r = xs.map i->',
      'd = i + 1 => d = i + 1',
      'foo 1#2 => foo 2',
    ]))

  test('a line edited as it goes into or out of the body is another node', () => {
    const inside = hosting('r = ', 'e 1', 'd')
    const outside = `${hosting('r = ', 'd')}\n    e 2`
    expect(byDiff(inside, outside)).not.toContain('d => e 2')
    expect(byDiff(outside, inside)).not.toContain('d => e 1')
  })
})

// A host whose last line leaves its body (#1004): the code the host kept is spread over the block
// that held it, so its span says nothing of what it is now.
describe('The host of a function keeps its identity when a line crosses the end of the body', () => {
  test.each(['', 'r = '])('host "%s"', (host) => {
    const inside = hosting(host, 'e = 2', 'd + e')
    const lastOutside = `${hosting(host, 'e = 2')}\n    d + e`
    const bothOutside = `${hosting(host)}\n    e = 2\n    d + e`
    const [hostLine, d, e, last] = [`${host}xs.map i->`, 'd = i + 1', 'e = 2', 'd + e'].map(
      (line) => `${line} => ${line}`,
    )
    const all = [hostLine, d, e, last]
    expect(byDiff(inside, lastOutside)).toEqual(all)
    expect(byDiff(inside, bothOutside)).toEqual(all)
    expect(byDiff(lastOutside, inside)).toEqual(all)
    expect(byDiff(bothOutside, inside)).toEqual(all)
    // As the editor's Shift+Tab does it.
    expect(byEdits(inside, lastOutside, ['        d + e', '    d + e'])).toEqual(all)
  })

  test.each(['', 'r = '])('host "%s" in the body of another function', (host) => {
    const outer = (inner: string) => `xs.map i->\n        ${inner}`
    const inside = `${host}i.map j->\n            k = j\n            k`
    const outside = `${host}i.map j->\n            k = j\n        k`
    const all = ['xs.map i->', `${host}i.map j->`, 'k = j', 'k'].map((line) => `${line} => ${line}`)
    expect(byDiff(outer(inside), outer(outside))).toEqual(all)
    expect(byDiff(outer(outside), outer(inside))).toEqual(all)
  })
})

describe('A line is known by its own code, not by that of the lines in it', () => {
  const host = (line: string) => `xs.map i->\n        ${line}`
  const inner = 'foo c->\n        d = c\n        d'
  const indented = 'foo c->\n            d = c\n            d'

  test('a function put around a host does not take its identity', () => {
    // Nor does the host keep it: its lines are indented too, and it is in another block.
    const expected = ['new => xs.map i->', 'new => foo c->', 'd = c => d = c', 'd => d']
    expect(byDiff(inner, host(indented))).toEqual(expected)
    // The header typed, and the lines indented one by one, in one update.
    expect(
      byEdits(
        inner,
        host(indented),
        ['', 'xs.map i->\n        '],
        ['        d = c', '            d = c'],
        ['        d', '            d'],
      ),
    ).toEqual(expected)
  })

  test('a function put around two lines, one of them edited: it is neither', () => {
    const lines = byDiff('foo 1\n    bar 2', `${host('foo 1')}\n        bar 3`)
    expect(lines.slice(0, 2)).toEqual(['new => xs.map i->', 'foo 1 => foo 1'])
    expect(['new => bar 3', 'bar 2 => bar 3']).toContain(lines[2])
  })

  test('a function that starts with the line’s own word put around it', () => {
    expect(byDiff('foo', 'foo c->\n        foo')).toEqual(['new => foo c->', 'foo => foo'])
    expect(byDiff('foo 1', 'foo c->\n        foo 8')[0]).toBe('new => foo c->')
  })

  test('a function put around a line that is given a name', () =>
    expect(byDiff('foo 1', host('x = foo 1'))).toEqual(['new => xs.map i->', 'foo 1 => x = foo 1']))

  test('a function taken from around an edited line: the line does not take its identity', () => {
    expect(byEdits(host('foo 1'), 'foo 2', ['xs.map i->\n        ', ''], ['1', '2'])).not.toContain(
      'xs.map i-> => foo 2',
    )
    expect(byDiff(host('foo 1'), 'foo 2')).not.toContain('xs.map i-> => foo 2')
  })
})

describe('Documentation does not tell whose line it is', () => {
  test('a documented line deleted above an edited one with similar documentation', () => {
    const before = '## Load the sales\n    foo 1\n    ## Load the prices\n    bar 2'
    expect(byDiff(before, '## Load the prices\n    bar 3')).toEqual(['bar 2 => bar 3'])
  })

  test('a line turned into the documentation of the edited one below it', () => {
    expect(byDiff('foo 1\n    bar 2', '## foo 1\n    bar 3')).toEqual(['bar 2 => bar 3'])
    expect(byEdits('foo 1\n    bar 2', '## foo 1\n    bar 3', ['', '## '], ['2', '3'])).toEqual([
      'bar 2 => bar 3',
    ])
  })

  test('a documented line merged with the next', () =>
    expect(byDiff('## d\n    foo 1\n    bar 2', '## d\n    foo 1 bar 2')).toEqual([
      'new => foo 1 bar 2',
    ]))

  test('the documented code replaced', () =>
    expect(byEdits('## d\n    foo 1', '## d\n    bar 2', ['foo 1', 'bar 2'])).toEqual([
      'new => bar 2',
    ]))
})

test('Two lines merged, with a new copy of the second one below: the merged line is neither', () =>
  expect(
    byEdits(
      'foo 1\n    bar 2\n    c',
      'foo 1 bar 2\n    bar 2\n    c',
      ['\n    ', ' '],
      ['\n    c', '\n    bar 2\n    c'],
    )[0],
  ).toBe('new => foo 1 bar 2'))

/** Replace the first `from` in the module's code. */
function replaceIn(edit: MutableModule, from: string, to: string) {
  const start = edit.root()!.code().indexOf(from)
  assert(start >= 0)
  const range = SourceRange.unsafeFromBounds(start, start + from.length)
  edit.applyTextEdits([SourceRangeEdit.replace(range, to)])
}

test('An expression that was a line does not bring its position to a new line', () => {
  const edit = parseModule(method('foo 1')).module.edit()
  const line = nodeLines(edit.root())[1]!
  const id = line.expression.externalId
  edit.getVersion(line.expression).mutableNodeMetadata().set('position', { x: 5, y: 6 })
  edit.syncToCode(method('(foo 1)'))
  replaceIn(edit, 'foo 1)', '0)\n    foo 1')
  const [, first, second] = nodeLines(edit.root())
  expect([first!, second!].map(label)).toEqual(['(0)', 'foo 1'])
  expect(first!.expression.externalId).toBe(id)
  expect(first!.expression.nodeMetadata.get('position')).toEqual({ x: 5, y: 6 })
  expect(second!.expression.nodeMetadata.get('position')).toBeUndefined()
})

/** The code as loaded from a file: a line without a name has the id of its expression, as they share a range. */
function loaded(code: string) {
  const edit = parseModule(code).module.edit()
  const spans = printWithSpans(edit.root()!).info
  setExternalIds(edit, spans, spanMapToIdMap(spans))
  return edit
}
/** Check that no two ranges would be saved with one id. */
function expectUniqueSavedIds(edit: MutableModule) {
  const saved = [...spanMapToIdMap(printWithSpans(edit.root()!).info).entries()]
  expect(new Set(saved.map(([, id]) => id)).size).toBe(saved.length)
}

test('Documentation added to a loaded line: no two ranges are saved with one id', () => {
  const edit = loaded(method('foo 1'))
  const id = nodeLines(edit.root())[1]!.expression.externalId
  edit.syncToCode(method('## doc\n    foo 1'))
  expect(nodeLines(edit.root())[1]!.expression.externalId).toBe(id)
  expectUniqueSavedIds(edit)
})

test('A loaded line moved, then documented: no two ranges are saved with one id', () => {
  const host = 'data.each r->\n        '
  const edit = loaded(method(host + 'rate\n        rate 1'))
  edit.syncToCode(method(host + 'rate 1\n    rate'))
  expectUniqueSavedIds(edit)
  edit.syncToCode(method(host + 'rate 1\n    ## doc\n    rate'))
  expectUniqueSavedIds(edit)
})

// Two clients edit the same state, and each gets the other's edit. Where both change one field, the
// one with the higher Yjs client id wins.
describe('Edits of one line by two clients at once', () => {
  function merged(before: string, a: string, b: string, higher: 'a' | 'b') {
    const base = new Y.Doc()
    const module = new MutableModule(base)
    module.syncToCode(method(before))
    const line = nodeLines(module.root())[1]!
    const id = line.expression.externalId
    const client = (code: string, clientID: number) => {
      const doc = new Y.Doc()
      Y.applyUpdateV2(doc, Y.encodeStateAsUpdateV2(base))
      doc.clientID = LOWEST_EDIT_CLIENT_ID + clientID
      new MutableModule(doc).syncToCode(method(code))
      return doc
    }
    const docA = client(a, higher === 'a' ? 2 : 1)
    const docB = client(b, higher === 'b' ? 2 : 1)
    Y.applyUpdateV2(docA, Y.encodeStateAsUpdateV2(docB))
    const root = new MutableModule(docA).root()!
    // Printing checks that the parent of every tree is the tree it is in.
    root.code()
    return nodeLines(root)
      .slice(1, -1)
      .map((line) => `${line.expression.externalId === id ? before : 'new'} => ${label(line)}`)
  }

  test('one puts it in parentheses, the other gives it a name', () => {
    expect(merged('foo 1', '(foo 1)', 'x = foo 1', 'a')).toEqual(['foo 1 => (foo 1)'])
    // The first client gave the id to the parentheses, which are not in the merged tree.
    expect(merged('foo 1', '(foo 1)', 'x = foo 1', 'b')).toEqual(['new => x = foo 1'])
  })

  test.each(['a', 'b'] as const)('one edits it, the other gives it a name; %s wins', (higher) =>
    expect(merged('foo 1', 'foo 2', 'x = foo 1', higher)).toEqual(['foo 1 => x = foo 2']),
  )
})

// A tree in a tree of its type: the bigger one must not get the identity of the smaller one. Another
// client's change of the smaller one would replace what the bigger one holds.
describe('Trees of one type in one another keep their identities', () => {
  /** The trees of a type, outermost first, by the first token of what they hold. */
  function trees(root: Ast | undefined, type: typeof BodyBlock | typeof App) {
    assert(root != null)
    const found: Ast[] = []
    visitRecursive(root, (ast) => {
      if (ast instanceof type) found.push(ast)
      return true
    })
    return found
  }
  const BODY = 'r = xs.map i->\n        bar 2\n        d\n    foo\n    y = 2'

  test.each([
    ['the last line of the body deleted', BODY.replace('\n        d', '')],
    ['the first line of the body deleted', BODY.replace('\n        bar 2', '')],
    ['a line of the body changed', BODY.replace('bar 2', 'bar 3')],
    ['a line added at the end of the body', BODY.replace('d\n', 'd\n        e\n')],
    ['the line after the body indented', BODY.replace('    foo', '        foo')],
    ['the line after the body deleted', BODY.replace('\n    foo', '')],
    ['the last lines of the method deleted', BODY.replace('\n    foo\n    y = 2', '')],
  ])('the blocks of a method and of a function in it: %s', (_, after) => {
    const edit = parseModule(method(BODY)).module.edit()
    const before = trees(edit.root(), BodyBlock).map((block) => block.id)
    expect(before).toHaveLength(3)
    edit.syncToCode(method(after))
    // The module's block, the method's and the function's.
    expect(trees(edit.root(), BodyBlock).map((block) => block.id)).toEqual(before)
  })

  test('the last line of the body of a function dedented: the method keeps its block', () => {
    const edit = parseModule(method(BODY)).module.edit()
    const [ofModule, ofMethod, ofFunction] = trees(edit.root(), BodyBlock).map(({ id }) => id)
    edit.syncToCode(method(BODY.replace('        d', '    d')))
    const after = trees(edit.root(), BodyBlock).map(({ id }) => id)
    expect(after.slice(0, 2)).toEqual([ofModule, ofMethod])
    // What the edit kept of the function's block is in two blocks: it is neither.
    expect(after).not.toContain(ofFunction)
  })

  test('a function put around the lines of a method: its body is not that of a function in it', () => {
    const edit = parseModule(method(BODY)).module.edit()
    const [ofModule, ofMethod, ofFunction] = trees(edit.root(), BodyBlock).map(({ id }) => id)
    // The new header is like the one below it, and a diff keeps that of the old one.
    const wrapped = `r = xs.map i->\n        ${BODY.replaceAll('\n', '\n    ')}`
    edit.syncToCode(method(wrapped))
    const after = trees(edit.root(), BodyBlock)
    expect(after).toHaveLength(4)
    expect(after.slice(0, 2).map(({ id }) => id)).toEqual([ofModule, ofMethod])
    expect(after[2]!.id).not.toBe(ofFunction)
  })

  test('two clients change the body of one function: the rest of the method stays', () => {
    const base = new Y.Doc()
    new MutableModule(base).syncToCode(method(BODY))
    for (const higher of [0, 1]) {
      const docs = [BODY.replace('\n        d', ''), BODY.replace('        d', '        7')].map(
        (after, i) => {
          const doc = new Y.Doc()
          Y.applyUpdateV2(doc, Y.encodeStateAsUpdateV2(base))
          doc.clientID = i === higher ? 2 : 1
          new MutableModule(doc).syncToCode(method(after))
          return doc
        },
      )
      Y.applyUpdateV2(docs[0]!, Y.encodeStateAsUpdateV2(docs[1]!))
      const code = new MutableModule(docs[0]!).root()!.code()
      for (const line of ['first = 0', 'r = xs.map i->', 'bar 2', 'foo', 'y = 2', 'last'])
        expect(code).toContain(line)
    }
  })

  test.each([
    { before: 'x = foo 1 2 3', after: 'x = foo 2 3' },
    { before: 'x = foo 1 2 3', after: 'x = foo 1 3' },
    { before: 'x = foo 1 2 3', after: 'x = foo 1 2' },
    { before: 'x = foo (bar 1) 2', after: 'x = foo (bar 1 2)' },
  ])('calls: $before to $after', ({ before, after }) => {
    const edit = parseModule(method(before)).module.edit()
    const call = trees(edit.root(), App)[0]!.id
    edit.syncToCode(method(after))
    expect(edit.root()!.code()).toBe(method(after))
    expect(trees(edit.root(), App)[0]!.id).toBe(call)
  })
})
