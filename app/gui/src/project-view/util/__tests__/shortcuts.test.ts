import { modKeyProp } from '@/composables/events'
import {
  decomposeKeybindString,
  defineKeybinds,
  defineRebindableKeybinds,
  keybindKeyOverride,
  keybindModifierFlags,
  modifiersForModifierFlags,
  normalizedKeyboardSegmentLookup,
} from '@/util/shortcuts'
import { mapEntries } from 'enso-common/src/utilities/data/object'
import { beforeAll, describe, expect, test, vi, type MockInstance } from 'vitest'
import { computed, shallowRef } from 'vue'

// See https://github.com/thymikee/jest-preset-angular/issues/245#issuecomment-576296325
class MockPointerEvent extends MouseEvent {}
beforeAll(() => {
  ;(window as any).PointerEvent = MockPointerEvent
})

test.each([
  { keybind: 'A', expected: { modifiers: [], key: 'A' } },
  { keybind: 'b', expected: { modifiers: [], key: 'B' } },
  { keybind: 'Space', expected: { modifiers: [], key: ' ' } },
  { keybind: 'Mod+Space', expected: { modifiers: ['Mod'], key: ' ' } },
  // `+`
  { keybind: 'Mod++', expected: { modifiers: ['Mod'], key: '+' } },
  // `+` and capitalization
  { keybind: 'mod++', expected: { modifiers: ['Mod'], key: '+' } },
  {
    keybind: 'Mod+Alt+Shift+PointerMain',
    expected: { modifiers: ['Mod', 'Alt', 'Shift'], key: 'PointerMain' },
  },
  // Misspelling. Assume it is an unknown key
  {
    keybind: 'shift+Alt+Mode+PointerMain',
    expected: { modifiers: ['Shift', 'Alt'], key: 'Mode' },
  },
  // Capitalization
  {
    keybind: 'shift+alt+mod+pointermain',
    expected: { modifiers: ['Shift', 'Alt', 'Mod'], key: 'PointerMain' },
  },
  // Repeated keys
  {
    keybind: 'A+A+A+A+A+A+A+A+A+A+A+A+A+A',
    expected: { modifiers: [], key: 'A' },
  },
  {
    keybind: 'mod++++++++++++++++',
    expected: { modifiers: ['Mod'], key: '+' },
  },
  // Misc tests
  {
    keybind: 'osDEleTE',
    // The specific key is OS-dependent. Look it up in the samee lookup used by
    // `decomposeKeybindString` so that it is guaranteed to be the right key on all systems.
    expected: { modifiers: [], key: normalizedKeyboardSegmentLookup['osdelete'] },
  },
])('Keybinds should be parsed correctly', ({ keybind, expected }) => {
  const decomposed = decomposeKeybindString(keybind)
  expect(decomposed).toEqual(expected)
})

const testBindings = defineKeybinds('testBindings', {
  mouse: ['PointerMain'],
  mouseWithModifier: ['Mod+PointerMain'],
  mouseWithAllModifiers: ['Shift+Alt+Mod+PointerMain'],
  a: ['A'],
  b: ['B'],
  anotherA: ['A'],
  aWithModifier: ['Shift+A'],
})

test.each([
  {
    event: new MouseEvent('click'),
    handlers: ['mouse', 'mouseWithModifier', 'mouseWithAllModifiers'],
    expected: ['mouse'],
  },
  {
    event: new MouseEvent('click'),
    passingHandlers: ['mouse', 'mouseWithModifier', 'mouseWithAllModifiers'],
    expected: ['mouse'],
    expectPropagation: true,
  },
  {
    event: new MouseEvent('click', { [modKeyProp]: true }),
    handlers: ['mouse', 'mouseWithModifier', 'mouseWithAllModifiers'],
    expected: ['mouseWithModifier'],
  },
  {
    event: new MouseEvent('click', { altKey: true }),
    handlers: ['mouse', 'mouseWithModifier', 'mouseWithAllModifiers'],
    expected: [],
    expectPropagation: true,
  },
  {
    event: new MouseEvent('click', { altKey: true, [modKeyProp]: true, shiftKey: true }),
    handlers: ['mouse', 'mouseWithModifier', 'mouseWithAllModifiers'],
    expected: ['mouseWithAllModifiers'],
  },
  {
    event: new KeyboardEvent('keypress', { key: 'A' }),
    handlers: ['a', 'b', 'anotherA', 'aWithModifier'],
    expected: ['a'],
  },
  {
    event: new KeyboardEvent('keypress', { key: 'B' }),
    handlers: ['a', 'b', 'anotherA', 'aWithModifier'],
    expected: ['b'],
  },
  {
    event: new KeyboardEvent('keypress', { key: 'A', shiftKey: true }),
    handlers: ['a', 'b', 'anotherA', 'aWithModifier'],
    expected: ['aWithModifier'],
  },
  {
    event: new KeyboardEvent('keypress', { key: 'A' }),
    handlers: ['b', 'aWithModifier'],
    passingHandlers: ['a', 'anotherA'],
    expected: ['a', 'anotherA'],
    expectPropagation: true,
  },
  {
    event: new KeyboardEvent('keypress', { key: 'A' }),
    handlers: ['anotherA', 'b', 'aWithModifier'],
    expected: ['anotherA'],
  },
])(
  'Event $event is handled by $expected (propagation expected: $expectPropagation)',
  ({ event, expected, expectPropagation, handlers, passingHandlers }) => {
    const definedHandlers: Record<string, MockInstance> = {}
    for (const handler of handlers ?? []) definedHandlers[handler] = vi.fn()
    for (const handler of passingHandlers ?? []) definedHandlers[handler] = vi.fn(() => false)
    const preventDefault = vi.spyOn(event, 'preventDefault')
    const stopImmediatePropagation = vi.spyOn(event, 'stopImmediatePropagation')

    const handler = testBindings.handler(definedHandlers)
    const handled = handler(event)

    const expectedSet = new Set(expected)
    for (const handler in definedHandlers) {
      if (expectedSet.has(handler)) expect(definedHandlers[handler], handler).toHaveBeenCalledOnce()
      else expect(definedHandlers[handler], handler).not.toHaveBeenCalled()
    }
    expect(handled).toBe(expectPropagation !== true)
    if (expectPropagation) {
      expect(preventDefault).not.toHaveBeenCalled()
      expect(stopImmediatePropagation).not.toHaveBeenCalled()
    } else {
      expect(preventDefault).toHaveBeenCalled()
      expect(stopImmediatePropagation).toHaveBeenCalled()
    }
  },
)

describe('defineRebindableKeybinds', () => {
  function rebindable(initial: Record<'undo' | 'redo', readonly string[]>) {
    const current = shallowRef(mapEntries(initial, (_key, bindings) => ({ bindings })))
    const keybinds = defineRebindableKeybinds<'undo' | 'redo'>(
      `rebindable-${Math.random()}`,
      () => current.value,
    )
    const set = (key: 'undo' | 'redo', bindings: readonly string[]) => {
      current.value = { ...current.value, [key]: { bindings } }
    }
    return { keybinds, set }
  }
  const keydown = (key: string, init: KeyboardEventInit = {}) =>
    new KeyboardEvent('keydown', { key, [modKeyProp]: true, ...init })

  test('follows a change of the bindings at once', () => {
    const { keybinds, set } = rebindable({ undo: ['Mod+Z'], redo: ['Mod+Y'] })
    const undo = vi.fn()
    const handler = keybinds.handler({ undo })
    expect(handler(keydown('z'))).toBe(true)
    set('undo', ['Mod+U'])
    expect(handler(keydown('z'))).toBe(false)
    expect(handler(keydown('u'))).toBe(true)
    expect(undo).toHaveBeenCalledTimes(2)
  })

  test('its `bindings` follow too, and Vue sees them change', () => {
    const { keybinds, set } = rebindable({ undo: ['Mod+Z'], redo: ['Mod+Y', 'Mod+Shift+Z'] })
    const undo = computed(() => keybinds.bindings.undo?.humanReadable)
    expect(Object.keys(keybinds.bindings)).toEqual(['undo', 'redo'])
    expect(keybinds.bindings.redo?.key).toBe('Y')
    expect(undo.value).toBe(`${modKeyProp === 'metaKey' ? 'Cmd' : 'Ctrl'} + Z`)
    set('undo', ['Mod+U'])
    expect(undo.value).toBe(`${modKeyProp === 'metaKey' ? 'Cmd' : 'Ctrl'} + U`)
    set('undo', [])
    expect(undo.value).toBeUndefined()
  })

  test('offers a key to the actions in their order, and ignores repeats', () => {
    const { keybinds } = rebindable({ undo: ['Mod+Z'], redo: ['Mod+Z'] })
    const calls: string[] = []
    const handler = keybinds.handler({
      undo: () => {
        calls.push('undo')
        return false
      },
      redo: () => void calls.push('redo'),
    })
    expect(handler(keydown('z'))).toBe(true)
    expect(calls).toEqual(['undo', 'redo'])
    expect(handler(keydown('z', { repeat: true }))).toBe(false)
  })

  test('an action without bindings never matches', () => {
    const { keybinds } = rebindable({ undo: [], redo: ['Mod+Y'] })
    const undo = vi.fn()
    expect(keybinds.handler({ undo })(keydown('z', { repeat: true }))).toBe(false)
    expect(keybinds.bindings.undo).toBeUndefined()
  })
})

test.each([
  [
    'a character of the layout (UK AltGr+E)',
    { key: 'é', code: 'KeyE', ctrlKey: true, altKey: true },
    1,
  ],
  ['the letter itself', { key: 'e', code: 'KeyE', ctrlKey: true, altKey: true }, 1],
  [
    'the letter where another layout has it',
    { key: 'e', code: 'KeyD', ctrlKey: true, altKey: true },
    1,
  ],
  ['another letter on that key', { key: 'f', code: 'KeyE', ctrlKey: true, altKey: true }, 0],
  ['the character without Alt', { key: 'é', code: 'KeyE', ctrlKey: true }, 0],
])('Mod+Alt and a letter: %s', (_name, init, expected) => {
  const open = vi.fn()
  const keybinds = defineKeybinds(`mod-alt-letter-${_name}`, { open: ['Mod+Alt+E'] })
  const { ctrlKey, ...rest } = init
  keybinds.handler({ open })(
    new KeyboardEvent('keydown', { ...rest, [modKeyProp]: ctrlKey } as KeyboardEventInit),
  )
  expect(open).toHaveBeenCalledTimes(expected)
})

// What Chromium on Windows sends for Ctrl+Alt+E on a UK keyboard: Ctrl+Alt is AltGr there, and with
// a character typed neither of the two is reported.
const ALT_GRAPH_E = { key: 'é', code: 'KeyE', modifierAltGraph: true }

test.each([
  ['Mod+Alt+E', ALT_GRAPH_E, 1],
  ['Mod+Alt+Shift+E', { ...ALT_GRAPH_E, key: 'É', shiftKey: true }, 1],
  ['Mod+Alt+E', { ...ALT_GRAPH_E, key: 'É', shiftKey: true }, 0],
  ['E', ALT_GRAPH_E, 0],
  // AltGr typed an ASCII character, or none: it is that key.
  ['Mod+Alt+Q', { key: '@', code: 'KeyQ', modifierAltGraph: true }, 0],
  ['Mod+Alt+E', { key: 'é', code: 'KeyE' }, 0],
] as const)('%s and AltGr: %o', (binding, init, expected) => {
  const open = vi.fn()
  const keybinds = defineKeybinds(`alt-graph-${Math.random()}`, { open: [binding] })
  keybinds.handler({ open })(new KeyboardEvent('keydown', init))
  // `Mod` is Cmd on a Mac, where Ctrl+Alt is no AltGr.
  expect(open).toHaveBeenCalledTimes(modKeyProp === 'ctrlKey' ? expected : 0)
})

/** The shortcut the settings' dialog captures from an event (`CaptureKeyboardShortcutModal`). */
function captured(event: KeyboardEvent): string {
  const modifiers = modifiersForModifierFlags(keybindModifierFlags(event))
  return [...modifiers, keybindKeyOverride(event) ?? event.key].join('+')
}

const MOD_ALT = { [modKeyProp]: true, altKey: true }
test.each([
  ['Option+K on a Mac', { key: '˚', code: 'KeyK', altKey: true }, 'Alt+˚'],
  ['Mod+Alt+R on a Russian layout', { key: 'к', code: 'KeyR', ...MOD_ALT }, 'Mod+Alt+к'],
  [
    'the same with Shift',
    { key: 'К', code: 'KeyR', shiftKey: true, ...MOD_ALT },
    'Mod+Alt+Shift+К',
  ],
  ['Option+E on a Mac, a dead key', { key: 'Dead', code: 'KeyE', ...MOD_ALT }, 'Mod+Alt+Dead'],
  ['a plain character of another layout', { key: 'к', code: 'KeyR', [modKeyProp]: true }, 'Mod+к'],
  ['a letter', { key: 'k', code: 'KeyK', altKey: true }, 'Alt+k'],
  ['a digit', { key: '@', code: 'Digit2', shiftKey: true, ...MOD_ALT }, 'Mod+Alt+Shift+2'],
])('captured, then fired: %s; as saved before too (%o, %s)', (_name, init, savedBefore) => {
  const event = () => new KeyboardEvent('keydown', init as KeyboardEventInit)
  for (const shortcut of [captured(event()), savedBefore]) {
    const run = vi.fn()
    const saved = { run: { bindings: [shortcut] } }
    defineRebindableKeybinds<'run'>(`captured-${Math.random()}`, () => saved).handler({ run })(
      event(),
    )
    expect(run, shortcut).toHaveBeenCalledTimes(1)
  }
})

test('Option+E on a Mac is the default Mod+Alt+E, though it is a dead key', () => {
  const open = vi.fn()
  const handler = defineKeybinds(`dead-${Math.random()}`, { open: ['Mod+Alt+E'] }).handler({ open })
  handler(new KeyboardEvent('keydown', { key: 'Dead', code: 'KeyE', ...MOD_ALT }))
  expect(open).toHaveBeenCalledTimes(1)
  handler(new KeyboardEvent('keydown', { key: 'Dead', code: 'KeyE' }))
  expect(open).toHaveBeenCalledTimes(1)
})

test.each([
  { code: 'Digit2', key: '@', expected: '2' },
  { code: 'KeyA', key: 'a', expected: undefined },
  { code: 'Numpad2', key: '2', expected: undefined },
  { ...ALT_GRAPH_E, expected: 'e' },
])('keybindKeyOverride($code, $key) is $expected', ({ expected, ...init }) => {
  expect(keybindKeyOverride(new KeyboardEvent('keydown', init))).toBe(expected)
})
