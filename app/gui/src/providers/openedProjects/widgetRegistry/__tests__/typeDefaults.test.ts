import * as engineLogAppend from '$/providers/engineLogAppend'
import { SuggestionDb } from '$/providers/openedProjects/suggestionDatabase'
import {
  makeArgument,
  makeMethod,
} from '$/providers/openedProjects/suggestionDatabase/mockSuggestion'
import {
  MAX_RETRY_DELAY_MS,
  RESOLVE_TYPE_EXPRESSION,
  RETRY_DELAY_MS,
  TypeDefaults,
  chooseComputedFrame,
  convertsBetween,
  hasWidgetConversion,
  isComputedValueFrame,
  isTypeDefault,
} from '$/providers/openedProjects/widgetRegistry/typeDefaults'
import { assert } from '@/util/assert'
import { flushPromises } from '@vue/test-utils'
import { Err, Ok, type Result } from 'enso-common/src/utilities/data/result'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { computed, effectScope, reactive, watch } from 'vue'
import { EXECUTION_STOPPED_MESSAGE } from 'ydoc-shared/languageServerTypes'
import type { ExternalId } from 'ydoc-shared/yjsModel'

type Args = ConstructorParameters<typeof TypeDefaults>
const make = (...args: [Args[0], Args[1], (Args[2] | undefined)?, Args[4]?]) => {
  const defaults = new TypeDefaults(
    args[0],
    args[1],
    args[2] ?? ((frame) => frame),
    'project',
    args[3],
  )
  created.push(defaults)
  return defaults
}
const created: TypeDefaults[] = []

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(engineLogAppend, 'reportWidgetSchemaMismatch').mockImplementation(() => {})
})
afterEach(() => {
  created.splice(0).forEach((defaults) => defaults.dispose())
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const DATE = 'Standard.Base.Data.Time.Date.Date'
const TEXT = 'Standard.Base.Data.Text.Text'
const INTEGER = 'Standard.Base.Data.Numbers.Integer'
const FILE = 'Standard.Base.System.File.File'
const NOTHING = 'Standard.Base.Nothing.Nothing'
const frameA = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' as ExternalId
const frameB = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb' as ExternalId

test('asks once per type and caches the answer', async () => {
  const query = vi.fn(async () => Ok({ widget: { constructor: 'Date_Input' } }))
  const defaults = make(() => true, query)
  expect(defaults.lookup(DATE, frameA)).toBeUndefined() // pending
  await flushPromises()
  expect(defaults.lookup(DATE, frameA)).toEqual({ kind: 'Date_Input' })
  expect(defaults.lookup(DATE, frameB)).toEqual({ kind: 'Date_Input' })
  expect(query).toHaveBeenCalledTimes(1)
  expect(query).toHaveBeenCalledWith(frameA, RESOLVE_TYPE_EXPRESSION(DATE))
})

test('does not ask for a type without a Widget conversion', () => {
  const query = vi.fn()
  const defaults = make(() => false, query)
  expect(defaults.lookup('My.Type', frameA)).toBeUndefined()
  expect(query).not.toHaveBeenCalled()
})

test.each([
  ['an error', { error: { step: 'type_default', message: 'boom' } }],
  ['a null widget', { widget: null }],
  ['an unreadable widget', { widget: { constructor: 'Nope' } }],
])('%s gives no default and is not asked again', async (_name, answer) => {
  const query = vi.fn(async () => Ok(answer))
  const defaults = make(() => true, query)
  defaults.lookup(DATE, frameA)
  await flushPromises()
  expect(defaults.lookup(DATE, frameA)).toBeUndefined()
  expect(query).toHaveBeenCalledTimes(1)
})

test('an unreadable widget is reported once', async () => {
  const report = vi.mocked(engineLogAppend.reportWidgetSchemaMismatch)
  const defaults = make(
    () => true,
    async () => Ok({ widget: { constructor: 'Nope' } }),
  )
  defaults.lookup(DATE, frameA)
  await flushPromises()
  defaults.lookup(DATE, frameA)
  expect(report).toHaveBeenCalledTimes(1)
})

const WIDGET = Ok({ widget: { constructor: 'Date_Input' } })
type Query = (frame: ExternalId, code: string) => Promise<Result<unknown> | null>

test.each([
  ['no result yet', () => Promise.resolve(null)],
  ['an Err result (a timeout)', () => Promise.resolve(Err('timeout'))],
  ['a rejected promise', () => Promise.reject(new Error('boom'))],
])('%s is asked again once the retry delay has passed', async (_name, failure) => {
  const query = vi.fn<Query>().mockImplementationOnce(failure).mockResolvedValueOnce(WIDGET)
  const defaults = make(() => true, query)
  defaults.lookup(DATE, frameA)
  await flushPromises()
  // The delay has not passed: no new query.
  expect(defaults.lookup(DATE, frameA)).toBeUndefined()
  await flushPromises()
  expect(query).toHaveBeenCalledTimes(1)
  vi.advanceTimersByTime(RETRY_DELAY_MS)
  expect(defaults.lookup(DATE, frameA)).toBeUndefined() // asks again
  await flushPromises()
  expect(defaults.lookup(DATE, frameA)).toEqual({ kind: 'Date_Input' })
  expect(query).toHaveBeenCalledTimes(2)
})

test('a failure does not re-run what called lookup until the timer fires', async () => {
  const query = vi.fn<Query>().mockResolvedValue(null)
  const defaults = make(() => true, query)
  const scope = effectScope()
  const runs = vi.fn()
  const result = scope.run(() =>
    computed(() => {
      runs()
      return defaults.lookup(DATE, frameA)
    }),
  )!
  void result.value
  await flushPromises()
  void result.value
  await flushPromises()
  expect(runs).toHaveBeenCalledTimes(1)
  expect(query).toHaveBeenCalledTimes(1)
  vi.advanceTimersByTime(RETRY_DELAY_MS)
  void result.value
  expect(runs).toHaveBeenCalledTimes(2)
  expect(query).toHaveBeenCalledTimes(2)
  scope.stop()
})

test('the retry delay doubles up to a cap and starts over after an answer', async () => {
  const query = vi.fn<Query>().mockResolvedValue(null)
  const defaults = make(() => true, query)
  const asks = async () => {
    defaults.lookup(DATE, frameA)
    await flushPromises()
    return query.mock.calls.length
  }
  expect(await asks()).toBe(1)
  let delay = RETRY_DELAY_MS
  for (let calls = 2; calls <= 8; calls++) {
    vi.advanceTimersByTime(delay - 1)
    expect(await asks()).toBe(calls - 1) // not yet
    vi.advanceTimersByTime(1)
    expect(await asks()).toBe(calls)
    delay = Math.min(delay * 2, MAX_RETRY_DELAY_MS)
  }
  expect(delay).toBe(MAX_RETRY_DELAY_MS)
  query.mockResolvedValueOnce(WIDGET)
  vi.advanceTimersByTime(MAX_RETRY_DELAY_MS)
  expect(await asks()).toBe(9)
  expect(defaults.lookup(DATE, frameA)).toEqual({ kind: 'Date_Input' })
})

test('a query a Stop ended is no failure of its frame: asked there again, backing off', async () => {
  const stopped = async () => Err(EXECUTION_STOPPED_MESSAGE)
  const query = vi
    .fn<Query>()
    .mockImplementationOnce(stopped)
    .mockImplementationOnce(stopped)
    .mockResolvedValueOnce(WIDGET)
  const pick = (preferred: ExternalId | undefined, avoid: ReadonlySet<ExternalId>) =>
    [preferred, frameB].find((frame) => frame != null && !avoid.has(frame))
  const defaults = make(() => true, query, pick)
  for (let ask = 0; ask < 3; ask++) {
    defaults.lookup(DATE, frameA)
    await flushPromises()
    // Not sooner than after any other query without an answer: a run that only reaches a stopped
    // component answers the same, however often it is asked.
    vi.advanceTimersByTime(RETRY_DELAY_MS * 2 ** ask - 1)
    defaults.lookup(DATE, frameA)
    await flushPromises()
    expect(query).toHaveBeenCalledTimes(ask + 1)
    vi.advanceTimersByTime(1)
  }
  expect(query.mock.calls.map(([frame]) => frame)).toEqual([frameA, frameA, frameA])
  expect(defaults.lookup(DATE, frameA)).toEqual({ kind: 'Date_Input' })
})

test('types are cached independently', async () => {
  const query = vi.fn<Query>().mockResolvedValue(WIDGET)
  const defaults = make(() => true, query)
  defaults.lookup(DATE, frameA)
  defaults.lookup('Standard.Base.Data.Text.Text', frameA)
  await flushPromises()
  expect(query).toHaveBeenCalledTimes(2)
})

test('hasWidgetConversion reads the suggestion database `Widget.from` entries', () => {
  const db = SuggestionDb.createMock([
    makeMethod('Standard.Base.Metadata.Widget.from', {
      args: [makeArgument('that', `${DATE}.type`)],
    }),
  ])
  expect(hasWidgetConversion(db, DATE)).toBe(true)
  expect(hasWidgetConversion(db, 'Standard.Base.Data.Text.Text')).toBe(false)
})

test('a query goes to another computed frame when the first callers frame is not computed', async () => {
  const query = vi.fn<Query>().mockResolvedValue(WIDGET)
  const defaults = make(
    () => true,
    query,
    (preferred) => (preferred === frameA ? frameB : preferred),
  )
  defaults.lookup(DATE, frameA)
  await flushPromises()
  expect(query).toHaveBeenCalledWith(frameB, RESOLVE_TYPE_EXPRESSION(DATE))
  expect(defaults.lookup(DATE, frameA)).toEqual({ kind: 'Date_Input' })
})

test('with no computed frame nothing is asked, and a retry picks the frame again', async () => {
  const query = vi.fn<Query>().mockResolvedValue(WIDGET)
  let available: ExternalId | undefined = undefined
  const defaults = make(
    () => true,
    query,
    () => available,
  )
  defaults.lookup(DATE, frameA)
  await flushPromises()
  expect(query).not.toHaveBeenCalled()
  expect(defaults.lookup(DATE, frameA)).toBeUndefined() // waiting for the retry
  available = frameB
  vi.advanceTimersByTime(RETRY_DELAY_MS)
  expect(defaults.lookup(DATE, frameA)).toBeUndefined() // asks again
  await flushPromises()
  expect(query).toHaveBeenCalledWith(frameB, RESOLVE_TYPE_EXPRESSION(DATE))
  expect(defaults.lookup(DATE, frameA)).toEqual({ kind: 'Date_Input' })
})

test('only a configuration a lookup returned is a type default', async () => {
  const defaults = make(
    () => true,
    async () => WIDGET,
  )
  defaults.lookup(DATE, frameA)
  await flushPromises()
  expect(isTypeDefault(defaults.lookup(DATE, frameA))).toBe(true)
  expect(isTypeDefault({ kind: 'Date_Input' })).toBe(false)
  expect(isTypeDefault(undefined)).toBe(false)
})

test('prefetch asks each union member once, never Nothing, and a later lookup asks nothing', async () => {
  const query = vi.fn<Query>().mockResolvedValue(WIDGET)
  const defaults = make((type) => type !== TEXT, query)
  defaults.prefetch([DATE, `${INTEGER} | ${NOTHING}`, TEXT, undefined, DATE], frameA)
  // Asked at once, in flight: prefetching again or looking up starts nothing.
  expect(query.mock.calls.map(([, code]) => code)).toEqual([
    RESOLVE_TYPE_EXPRESSION(DATE),
    RESOLVE_TYPE_EXPRESSION(INTEGER),
  ])
  defaults.prefetch([DATE, INTEGER], frameA)
  defaults.lookup(DATE, frameA)
  await flushPromises()
  expect(defaults.lookup(DATE, frameB)).toEqual({ kind: 'Date_Input' })
  defaults.prefetch([DATE], frameB)
  expect(query).toHaveBeenCalledTimes(2)
})

test('prefetch without a frame asks in any computed one', async () => {
  const query = vi.fn<Query>().mockResolvedValue(WIDGET)
  const pick = vi.fn((preferred: ExternalId | undefined) => preferred ?? frameB)
  const defaults = make(() => true, query, pick)
  defaults.prefetch([DATE])
  expect(pick).toHaveBeenCalledWith(undefined, expect.anything())
  expect(query).toHaveBeenCalledWith(frameB, RESOLVE_TYPE_EXPRESSION(DATE))
  await flushPromises()
  expect(defaults.lookup(DATE, frameA)).toEqual({ kind: 'Date_Input' })
})

test('prefetch reads nothing reactively', async () => {
  const query = vi.fn<Query>().mockResolvedValue(WIDGET)
  const defaults = make(() => true, query)
  let runs = 0
  const scope = effectScope()
  scope.run(() =>
    watch(
      computed(() => {
        runs++
        defaults.prefetch([DATE], frameA)
        return runs
      }),
      () => {},
      { immediate: true },
    ),
  )
  await flushPromises()
  // The answer arrived, and the computed that prefetched did not run again.
  expect(defaults.lookup(DATE, frameA)).toEqual({ kind: 'Date_Input' })
  expect(runs).toBe(1)
  scope.stop()
})

const frameC = 'cccccccc-cccc-cccc-cccc-cccccccccccc' as ExternalId
const frameStale = 'dddddddd-dddd-dddd-dddd-dddddddddddd' as ExternalId

test('a computed entry that is not a candidate (a stale one) is never chosen', () => {
  const computed = new Set([frameStale, frameB])
  const isComputed = (frame: ExternalId) => computed.has(frame)
  // The registry holds the stale entry; the graph's nodes are only B and C.
  expect(chooseComputedFrame(frameA, new Set(), [frameB, frameC], isComputed)).toBe(frameB)
  expect(chooseComputedFrame(frameA, new Set([frameB]), [frameB, frameC], isComputed)).toBe(
    undefined,
  )
})

test('the caller frame is chosen when computed and not avoided', () => {
  const isComputed = () => true
  expect(chooseComputedFrame(frameA, new Set(), [frameB], isComputed)).toBe(frameA)
  expect(chooseComputedFrame(frameA, new Set([frameA]), [frameB], isComputed)).toBe(frameB)
})

test('a frame the query failed in is not asked again while another exists', async () => {
  const query = vi.fn<Query>().mockResolvedValue(null)
  const pick = vi.fn((preferred: ExternalId | undefined, avoid: ReadonlySet<ExternalId>) =>
    [preferred, frameB].find((frame) => frame != null && !avoid.has(frame)),
  )
  const defaults = make(() => true, query, pick)
  defaults.lookup(DATE, frameA)
  await flushPromises()
  vi.advanceTimersByTime(RETRY_DELAY_MS)
  defaults.lookup(DATE, frameA)
  await flushPromises()
  expect(query.mock.calls.map(([frame]) => frame)).toEqual([frameA, frameB])
  // Both failed: it starts over instead of giving up.
  vi.advanceTimersByTime(2 * RETRY_DELAY_MS)
  defaults.lookup(DATE, frameA)
  await flushPromises()
  expect(query.mock.calls.map(([frame]) => frame)).toEqual([frameA, frameB, frameA])
})

const answerFor = (answers: Record<string, unknown>) => async (_frame: ExternalId, code: string) =>
  Ok(answers[Object.keys(answers).find((t) => code.includes(`'${t}'`))!])

test('a union asks each member once and composes them', async () => {
  const query = vi.fn(
    answerFor({
      [TEXT]: { widget: { constructor: 'Text_Input' } },
      [INTEGER]: { widget: { constructor: 'Numeric_Input' } },
    }),
  )
  const defaults = make(() => true, query)
  const union = `${TEXT} | ${INTEGER} | ${NOTHING}`
  expect(defaults.lookup(union, frameA)).toBeUndefined() // pending
  await flushPromises()
  expect(defaults.lookup(union, frameA)).toMatchObject({
    kind: 'Union',
    kinds: [{ label: 'Text' }, { label: 'Integer' }, { label: 'Nothing', config: null }],
  })
  expect(query).toHaveBeenCalledTimes(2) // Nothing is never asked
  defaults.lookup(TEXT, frameB)
  expect(query).toHaveBeenCalledTimes(2) // members are cached as types
})

test('a composed union is a type default, with a stable identity', async () => {
  const defaults = make(
    () => true,
    answerFor({
      [TEXT]: { widget: { constructor: 'Text_Input' } },
      [INTEGER]: { widget: { constructor: 'Numeric_Input' } },
    }),
  )
  const union = `${TEXT} | ${INTEGER}`
  defaults.lookup(union, frameA)
  await flushPromises()
  const first = defaults.lookup(union, frameA)
  expect(first?.kind).toBe('Union')
  expect(isTypeDefault(first)).toBe(true)
  expect(defaults.lookup(union, frameA)).toBe(first)
})

test('a member without a Widget conversion is not asked and not a kind', async () => {
  const query = vi.fn(async () => Ok({ widget: { constructor: 'Text_Input' } }))
  const defaults = make((t) => t === TEXT, query)
  const repr = `${TEXT} | Standard.Base.Network.URI.URI`
  defaults.lookup(repr, frameA)
  await flushPromises()
  expect(defaults.lookup(repr, frameA)).toEqual({ kind: 'Text_Input' })
  expect(query).toHaveBeenCalledTimes(1)
})

test('Integer | Nothing is no longer just Integers widget', async () => {
  const defaults = make(
    () => true,
    async () => Ok({ widget: { constructor: 'Numeric_Input' } }),
  )
  const repr = `${INTEGER} | ${NOTHING}`
  defaults.lookup(repr, frameA)
  await flushPromises()
  expect(defaults.lookup(repr, frameA)?.kind).toBe('Union')
})

test('a conversion between members drops the absorbed one', async () => {
  const defaults = make(
    () => true,
    answerFor({
      [TEXT]: { widget: { constructor: 'Text_Input' } },
      [FILE]: {
        /* eslint-disable camelcase */
        widget: { constructor: 'File_Browse', existing_only: true, action: 'Open', file_types: [] },
        /* eslint-enable camelcase */
      },
    }),
    undefined,
    (source, target) => source === TEXT && target === FILE,
  )
  defaults.lookup(`${TEXT} | ${FILE}`, frameA)
  await flushPromises()
  expect(defaults.lookup(`${TEXT} | ${FILE}`, frameA)?.kind).toBe('File_Browse')
})

test('a union re-composes when a conversion appears, and is stable until then', async () => {
  const known = reactive(new Set<string>())
  const defaults = make(
    () => true,
    answerFor({
      [TEXT]: { widget: { constructor: 'Text_Input' } },
      [INTEGER]: { widget: { constructor: 'Numeric_Input' } },
    }),
    undefined,
    (source, target) => known.has(`${source}>${target}`),
  )
  const union = `${TEXT} | ${INTEGER}`
  defaults.lookup(union, frameA)
  await flushPromises()
  const seen: (string | undefined)[] = []
  const scope = effectScope()
  const config = scope.run(() => computed(() => defaults.lookup(union, frameA)))!
  scope.run(() => watch(config, (value) => seen.push(value?.kind), { flush: 'sync' }))
  const first = config.value
  expect(first?.kind).toBe('Union')
  expect(defaults.lookup(union, frameA)).toBe(first)
  known.add(`${TEXT}>${INTEGER}`)
  expect(config.value?.kind).toBe('Numeric_Input')
  expect(seen).toEqual(['Numeric_Input'])
  scope.stop()
})

test('convertsBetween reads the suggestion database `Target.from` entries', () => {
  const db = SuggestionDb.createMock([
    makeMethod(`${FILE}.from`, { args: [makeArgument('that', TEXT)] }),
  ])
  expect(convertsBetween(db, TEXT, FILE)).toBe(true)
  expect(convertsBetween(db, FILE, TEXT)).toBe(false)
})

test('a type whose default is a resolver has no static default, and says what it reads', async () => {
  const report = vi.mocked(engineLogAppend.reportWidgetSchemaMismatch)
  const resolver = { dependencies: ['self'], searchable: false }
  const query = vi.fn(async () => Ok({ widget: null, resolver }))
  const defaults = make(() => true, query)
  expect(defaults.resolverDefault(DATE, frameA)).toBeUndefined() // pending
  await flushPromises()
  expect(defaults.lookup(DATE, frameA)).toBeUndefined()
  expect(defaults.resolverDefault(DATE, frameA)).toEqual(resolver)
  expect(defaults.resolverDefault(`${DATE} | ${TEXT}`, frameA)).toBeUndefined()
  expect(query).toHaveBeenCalledTimes(1)
  expect(report).not.toHaveBeenCalled()
})

test('a static default is no resolver default', async () => {
  const defaults = make(
    () => true,
    async () => Ok({ widget: { constructor: 'Date_Input' } }),
  )
  defaults.lookup(DATE, frameA)
  await flushPromises()
  expect(defaults.resolverDefault(DATE, frameA)).toBeUndefined()
})

test('a lookup in a computed re-runs as soon as the answer arrives, with no timer', async () => {
  let answer!: (value: Result<unknown>) => void
  const query = vi.fn<Query>(() => new Promise((resolve) => (answer = resolve)))
  const defaults = make(() => true, query)
  const scope = effectScope()
  const config = scope.run(() => computed(() => defaults.lookup(DATE, frameA)))!
  expect(config.value).toBeUndefined()
  answer(WIDGET)
  await flushPromises()
  expect(vi.getTimerCount()).toBe(0)
  expect(config.value).toEqual({ kind: 'Date_Input' })
  expect(query).toHaveBeenCalledTimes(1)
  scope.stop()
})

test('two types asked at once settle independently', async () => {
  const pending = new Map<string, (value: Result<unknown> | null) => void>()
  const query = vi.fn<Query>(
    (_frame, code) =>
      new Promise((resolve) => pending.set(code.includes(`'${DATE}'`) ? DATE : TEXT, resolve)),
  )
  const defaults = make(() => true, query)
  const scope = effectScope()
  const date = scope.run(() => computed(() => defaults.lookup(DATE, frameA)))!
  const text = scope.run(() => computed(() => defaults.lookup(TEXT, frameA)))!
  expect([date.value, text.value]).toEqual([undefined, undefined])
  expect(query).toHaveBeenCalledTimes(2)
  // Text fails first; Date answers while Text waits for its retry.
  pending.get(TEXT)!(null)
  await flushPromises()
  pending.get(DATE)!(WIDGET)
  await flushPromises()
  expect([date.value, text.value]).toEqual([{ kind: 'Date_Input' }, undefined])
  query.mockResolvedValueOnce(Ok({ widget: { constructor: 'Text_Input' } }))
  vi.advanceTimersByTime(RETRY_DELAY_MS)
  expect(text.value).toBeUndefined() // asks again
  await flushPromises()
  expect([date.value, text.value]).toEqual([{ kind: 'Date_Input' }, { kind: 'Text_Input' }])
  expect(query).toHaveBeenCalledTimes(3)
  scope.stop()
})

test('choosing the frame does not make the lookup depend on what the frame pick reads', async () => {
  const computedFrames = reactive(new Set<ExternalId>([frameA]))
  const pick = (preferred: ExternalId | undefined) =>
    preferred != null && computedFrames.has(preferred) ? preferred : undefined
  const query = vi.fn<Query>(() => new Promise(() => {})) // never answers
  const defaults = make(() => true, query, pick)
  const scope = effectScope()
  const runs = vi.fn()
  const config = scope.run(() =>
    computed(() => {
      runs()
      return defaults.lookup(DATE, frameA)
    }),
  )!
  void config.value
  expect(query).toHaveBeenCalledWith(frameA, RESOLVE_TYPE_EXPRESSION(DATE))
  computedFrames.add(frameB)
  computedFrames.delete(frameA)
  void config.value
  expect(runs).toHaveBeenCalledTimes(1)
  scope.stop()
})

test('a query in flight when the instance is disposed starts no retry timer', async () => {
  let answer!: (value: Result<unknown> | null) => void
  const query = vi.fn<Query>(() => new Promise((resolve) => (answer = resolve)))
  const defaults = make(() => true, query)
  defaults.lookup(DATE, frameA)
  defaults.dispose()
  answer(null)
  await flushPromises()
  expect(vi.getTimerCount()).toBe(0)
  vi.advanceTimersByTime(MAX_RETRY_DELAY_MS)
  expect(query).toHaveBeenCalledTimes(1)
})

test('a frame that answers another type is no longer avoided', async () => {
  const query = vi.fn<Query>(answerFor({ [TEXT]: { widget: { constructor: 'Text_Input' } } }))
  // Date fails in A (no result yet), then would be asked in B instead.
  query.mockResolvedValueOnce(null)
  const pick = vi.fn((preferred: ExternalId | undefined, avoid: ReadonlySet<ExternalId>) =>
    [preferred, frameB].find((frame) => frame != null && !avoid.has(frame)),
  )
  const defaults = make(() => true, query, pick)
  defaults.lookup(DATE, frameA)
  await flushPromises()
  // Text answers in A: A works now, so Date's retry asks there again.
  defaults.lookup(TEXT, frameA)
  await flushPromises()
  vi.advanceTimersByTime(RETRY_DELAY_MS)
  defaults.lookup(DATE, frameA)
  await flushPromises()
  expect(query.mock.calls.map(([frame, code]) => [frame, code.includes(`'${DATE}'`)])).toEqual([
    [frameA, true],
    [frameA, false],
    [frameA, true],
  ])
})

test('the type name is written as an escaped text literal', async () => {
  const { Ast } = await import('@/util/ast')
  const expression = Ast.parseExpression(RESOLVE_TYPE_EXPRESSION("My.Type'Name"))!
  const { args } = Ast.analyzeAppLike(expression)
  const name = args.at(-1)
  assert(name instanceof Ast.TextLiteral)
  expect(name.rawTextContent).toBe("My.Type'Name")
  expect(RESOLVE_TYPE_EXPRESSION(DATE)).toBe(
    `Standard.Base.Meta.call_module_method 'Standard.Base.Metadata.Widget_Query' 'resolve_type' [] '${DATE}'`,
  )
})

/* eslint-disable camelcase */
const VECTOR = 'Standard.Base.Data.Vector.Vector'

test('Text | Vector Text: the list kind takes Text items, is a type default, and is stable', async () => {
  const query = vi.fn(answerFor({ [TEXT]: { widget: { constructor: 'Text_Input' } } }))
  // An applied type has no `Widget.from`: only Text is asked.
  const defaults = make((t) => t === TEXT, query)
  const union = `${TEXT} | ${VECTOR} ${TEXT}`
  expect(defaults.lookup(union, frameA)).toBeUndefined() // pending
  await flushPromises()
  const composed = defaults.lookup(union, frameA)
  expect(composed).toEqual({
    kind: 'Union',
    kinds: [
      { label: 'Text', config: { kind: 'Text_Input' } },
      {
        label: 'Vector Text',
        config: { kind: 'Vector_Editor', item_editor: { kind: 'Text_Input' }, item_default: "''" },
      },
    ],
  })
  expect(query).toHaveBeenCalledTimes(1)
  expect(defaults.lookup(union, frameA)).toBe(composed)
  const listKind = composed?.kind === 'Union' ? composed.kinds[1]!.config : undefined
  expect(isTypeDefault(listKind ?? undefined)).toBe(true)
})

test('a list of a type without a widget is no kind', async () => {
  const defaults = make(
    (t) => t === TEXT,
    answerFor({ [TEXT]: { widget: { constructor: 'Text_Input' } } }),
  )
  const union = `${TEXT} | ${VECTOR} ${FILE}`
  defaults.lookup(union, frameA)
  await flushPromises()
  expect(defaults.lookup(union, frameA)).toEqual({ kind: 'Text_Input' })
})

test('a list beside only Nothing composes as before', async () => {
  const defaults = make(
    () => true,
    answerFor({ [TEXT]: { widget: { constructor: 'Text_Input' } } }),
  )
  const union = `${VECTOR} ${TEXT} | ${NOTHING}`
  defaults.lookup(union, frameA)
  await flushPromises()
  expect(defaults.lookup(union, frameA)).toBeUndefined()
})

test("a list's new item is its item kind's default, a union element's first", async () => {
  const defaults = make(
    (t) => t === DATE || t === TEXT,
    answerFor({
      [DATE]: { widget: { constructor: 'Date_Input' } },
      [TEXT]: { widget: { constructor: 'Text_Input' } },
    }),
  )
  const union = `${TEXT} | ${VECTOR} (${DATE} | ${TEXT})`
  defaults.lookup(union, frameA)
  await flushPromises()
  defaults.lookup(union, frameA)
  await flushPromises()
  expect(defaults.lookup(union, frameA)).toMatchObject({
    kind: 'Union',
    kinds: [
      { label: 'Text' },
      {
        config: {
          kind: 'Vector_Editor',
          item_editor: { kind: 'Union', kinds: [{ label: 'Date' }, { label: 'Text' }] },
          item_default: 'Date.today',
        },
      },
    ],
  })
})

test("prefetch asks a `Vector X` member's element types, not the applied type", () => {
  const query = vi.fn<Query>().mockResolvedValue(WIDGET)
  const defaults = make((type) => !type.startsWith(VECTOR), query)
  defaults.prefetch([`${TEXT} | ${VECTOR} (${DATE} | ${INTEGER})`], frameA)
  expect(query.mock.calls.map(([, code]) => code)).toEqual([
    RESOLVE_TYPE_EXPRESSION(TEXT),
    RESOLVE_TYPE_EXPRESSION(DATE),
    RESOLVE_TYPE_EXPRESSION(INTEGER),
  ])
})

test('an expression in a function frame body is not a frame to run a query in', () => {
  // The engine runs one-shot queries in the frame of an expression it computed itself; a body
  // expression's value is a snapshot of a finished call, with no frame to run in.
  expect(isComputedValueFrame('Value', false)).toBe(true)
  expect(isComputedValueFrame('Value', true)).toBe(false)
  expect(isComputedValueFrame('Pending', false)).toBe(false)
  expect(isComputedValueFrame(undefined, false)).toBe(false)
})
