import { selectionMouseBindings } from '@/bindings'
import { useGraphHover, useSelection } from '@/composables/selection'
import { provideGlobalEventRegistry } from '@/providers/globalEventRegistry'
import { assert } from '@/util/assert'
import { Rect } from '@/util/data/rect'
import { Vec2 } from '@/util/data/vec2'
import { isPointer, pointerButtonToEventInfo, type BindingInfo } from '@/util/shortcuts'
import { appWithSetup } from '@/util/testing'
import { beforeAll, describe, expect, test, vi } from 'vitest'
import { nextTick, ref, shallowReactive } from 'vue'
import { modKeyProp } from '../events'
import { useGlobalKeyboard } from '../keyboard'
import { useNavigator } from '../navigator'

function selectionWithMockData() {
  const rects = new Map()
  rects.set(1, Rect.FromBounds(1, 1, 10, 10))
  rects.set(2, Rect.FromBounds(20, 1, 30, 10))
  rects.set(3, Rect.FromBounds(1, 20, 10, 30))
  rects.set(4, Rect.FromBounds(20, 20, 30, 30))

  const mockDom = document.createElement('div')
  mockDom.style.width = '500px'
  mockDom.style.height = '300px'
  vi.spyOn(mockDom, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 500, 300))

  const globalEventRegistry = provideGlobalEventRegistry()
  const navigator = useNavigator(ref(mockDom), useGlobalKeyboard(globalEventRegistry))

  const selection = useSelection(navigator, rects)
  selection.setSelection(new Set([1, 2]))
  return { selection, mockDom }
}

const bindingReplace = selectionMouseBindings.bindings.replace
const bindingAdd = selectionMouseBindings.bindings.add
const bindingRemove = selectionMouseBindings.bindings.remove
const bindingToggle = selectionMouseBindings.bindings.toggle
const bindingInvert = selectionMouseBindings.bindings.invert

test.each`
  click | binding           | expected
  ${1}  | ${bindingReplace} | ${[1]}
  ${3}  | ${bindingReplace} | ${[3]}
  ${1}  | ${bindingToggle}  | ${[2]}
  ${3}  | ${bindingToggle}  | ${[1, 2, 3]}
  ${1}  | ${bindingAdd}     | ${[1, 2]}
  ${3}  | ${bindingAdd}     | ${[1, 2, 3]}
  ${1}  | ${bindingAdd}     | ${[1, 2]}
  ${3}  | ${bindingAdd}     | ${[1, 2, 3]}
  ${1}  | ${bindingRemove}  | ${[2]}
  ${3}  | ${bindingRemove}  | ${[1, 2]}
  ${1}  | ${bindingInvert}  | ${[2]}
  ${3}  | ${bindingInvert}  | ${[1, 2, 3]}
`('Selection by single click at $click', async ({ click, binding, expected }) => {
  const [, app] = await appWithSetup(() => {
    const { selection, mockDom } = selectionWithMockData()
    // Position is zero, because this method should not depend on click position
    selection.handleSelectionOf(
      mockPointerEvent('click', Vec2.Zero, binding, mockDom),
      new Set([click]),
    )
    expect([...selection.selected.value]).toEqual(expected)
  })
  app.unmount()
})

const areas: Record<string, Rect> = {
  left: Rect.FromBounds(0, 0, 10, 30),
  right: Rect.FromBounds(20, 0, 30, 30),
  top: Rect.FromBounds(0, 0, 30, 10),
  bottom: Rect.FromBounds(0, 20, 30, 30),
  all: Rect.FromBounds(0, 0, 30, 30),
}

test.each`
  areaId      | binding           | expected
  ${'left'}   | ${bindingReplace} | ${[1, 3]}
  ${'right'}  | ${bindingReplace} | ${[2, 4]}
  ${'top'}    | ${bindingReplace} | ${[1, 2]}
  ${'bottom'} | ${bindingReplace} | ${[3, 4]}
  ${'all'}    | ${bindingReplace} | ${[1, 2, 3, 4]}
  ${'left'}   | ${bindingToggle}  | ${[1, 2, 3]}
  ${'right'}  | ${bindingToggle}  | ${[1, 2, 4]}
  ${'top'}    | ${bindingToggle}  | ${[]}
  ${'bottom'} | ${bindingToggle}  | ${[1, 2, 3, 4]}
  ${'all'}    | ${bindingToggle}  | ${[1, 2, 3, 4]}
  ${'left'}   | ${bindingAdd}     | ${[1, 2, 3]}
  ${'right'}  | ${bindingAdd}     | ${[1, 2, 4]}
  ${'top'}    | ${bindingAdd}     | ${[1, 2]}
  ${'bottom'} | ${bindingAdd}     | ${[1, 2, 3, 4]}
  ${'all'}    | ${bindingAdd}     | ${[1, 2, 3, 4]}
  ${'left'}   | ${bindingRemove}  | ${[2]}
  ${'right'}  | ${bindingRemove}  | ${[1]}
  ${'top'}    | ${bindingRemove}  | ${[]}
  ${'bottom'} | ${bindingRemove}  | ${[1, 2]}
  ${'all'}    | ${bindingRemove}  | ${[]}
  ${'left'}   | ${bindingInvert}  | ${[2, 3]}
  ${'right'}  | ${bindingInvert}  | ${[1, 4]}
  ${'top'}    | ${bindingInvert}  | ${[]}
  ${'bottom'} | ${bindingInvert}  | ${[1, 2, 3, 4]}
  ${'all'}    | ${bindingInvert}  | ${[3, 4]}
`(
  'Selection by dragging $areaId area with $binding.humanReadable',
  async ({ areaId, binding, expected }) => {
    const area = areas[areaId]!
    const dragCase = async (start: Vec2, stop: Vec2) => {
      const [test, app] = await appWithSetup(async () => {
        const { selection, mockDom } = selectionWithMockData()
        await nextTick()
        mockDom.dispatchEvent(mockPointerEvent('pointerdown', start, binding, mockDom))
        mockDom.dispatchEvent(mockPointerEvent('pointermove', start, binding, mockDom))
        mockDom.dispatchEvent(mockPointerEvent('pointermove', stop, binding, mockDom))
        expect(selection.selected.value).toEqual(new Set(expected))
        mockDom.dispatchEvent(mockPointerEvent('pointerup', stop, binding, mockDom))
        expect(selection.selected.value).toEqual(new Set(expected))
      })
      await test
      app.unmount()
    }

    // We should select same set of nodes, regardless of drag direction
    await dragCase(new Vec2(area.left, area.top), new Vec2(area.right, area.bottom))
    await dragCase(new Vec2(area.right, area.bottom), new Vec2(area.left, area.top))
    await dragCase(new Vec2(area.left, area.bottom), new Vec2(area.right, area.top))
    await dragCase(new Vec2(area.right, area.top), new Vec2(area.left, area.bottom))
  },
)

// See https://github.com/thymikee/jest-preset-angular/issues/245#issuecomment-576296325
class MockPointerEvent extends MouseEvent {
  readonly pointerId: number
  constructor(
    type: string,
    options: MouseEventInit & { target?: Element | undefined; currentTarget?: Element | undefined },
  ) {
    super(type, options)
    vi.spyOn<MouseEvent, 'currentTarget'>(this, 'currentTarget', 'get').mockReturnValue(
      options.currentTarget ?? null,
    )
    vi.spyOn<MouseEvent, 'target'>(this, 'target', 'get').mockReturnValue(options.target ?? null)
    this.pointerId = 4
  }
}

beforeAll(() => {
  ;(window as any).PointerEvent = MockPointerEvent
})

let lastEventTimestamp = 0
function mockPointerEvent(
  type: string,
  pos: Vec2,
  binding: BindingInfo,
  target: Element,
): PointerEvent {
  const modifiersSet = new Set(binding.modifiers)
  assert(isPointer(binding.key))
  const { button, buttons } = pointerButtonToEventInfo(binding.key)
  const event = new MockPointerEvent(type, {
    altKey: modifiersSet.has('Alt'),
    shiftKey: modifiersSet.has('Shift'),
    [modKeyProp]: modifiersSet.has('Mod'),
    clientX: pos.x,
    clientY: pos.y,
    button,
    buttons,
    target: target,
    currentTarget: target,
  }) as PointerEvent
  // Ensure that events sent during testing are not deduplicated
  if (event.timeStamp === lastEventTimestamp)
    Object.defineProperty(event, 'timeStamp', { value: event.timeStamp + 1 })
  lastEventTimestamp = event.timeStamp

  return event
}

test('a click in the rectangle of an element that is not hit by a point selects nothing, a drag over it selects it', async () => {
  const run = async (start: Vec2, stop: Vec2) => {
    let selected: number[] = []
    const [test, app] = await appWithSetup(async () => {
      const rects = new Map([
        [1, Rect.FromBounds(1, 1, 10, 10)],
        [2, Rect.FromBounds(20, 1, 30, 10)],
      ])
      const mockDom = document.createElement('div')
      vi.spyOn(mockDom, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 500, 300))
      const navigator = useNavigator(ref(mockDom), useGlobalKeyboard(provideGlobalEventRegistry()))
      // 1 is a host whose rectangle holds its frame: a point in it is not a click on the host.
      const selection = useSelection(navigator, rects, { pointHit: (id) => id !== 1 })
      selection.setSelection(new Set([2]))
      await nextTick()
      const binding = bindingReplace
      mockDom.dispatchEvent(mockPointerEvent('pointerdown', start, binding, mockDom))
      mockDom.dispatchEvent(mockPointerEvent('pointermove', start, binding, mockDom))
      if (!stop.equals(start))
        mockDom.dispatchEvent(mockPointerEvent('pointermove', stop, binding, mockDom))
      selected = [...selection.selected.value]
      mockDom.dispatchEvent(mockPointerEvent('pointerup', stop, binding, mockDom))
    })
    await test
    app.unmount()
    return selected
  }
  expect(await run(new Vec2(5, 5), new Vec2(5, 5))).toEqual([])
  // A press that slips by a pixel is still a click: it does not select the host by overlap.
  expect(await run(new Vec2(5, 5), new Vec2(6, 5))).toEqual([])
  expect(await run(new Vec2(5, 5), new Vec2(7, 7))).toEqual([])
  expect(await run(new Vec2(25, 5), new Vec2(25, 5))).toEqual([2])
  expect(await run(new Vec2(0, 0), new Vec2(12, 12))).toEqual([1])
})

test('an element gone since it was selected is dropped when a click extends the selection', async () => {
  const [, app] = await appWithSetup(() => {
    const rects = new Map([
      [1, Rect.FromBounds(1, 1, 10, 10)],
      [2, Rect.FromBounds(20, 1, 30, 10)],
    ])
    const mockDom = document.createElement('div')
    vi.spyOn(mockDom, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 500, 300))
    const navigator = useNavigator(ref(mockDom), useGlobalKeyboard(provideGlobalEventRegistry()))
    // 1 is a line of a frame; 2 a node of the method. As in the graph, an element that is gone is
    // in the method's scope.
    const present = shallowReactive(new Set([1, 2]))
    const selection = useSelection(navigator, rects, {
      isValid: (id) => present.has(id),
      scopeOf: (id) => (id === 1 && present.has(id) ? 'frame' : 'method'),
    })
    selection.setSelection(new Set([1]))
    // The frame is closed: its line is gone.
    present.delete(1)
    selection.handleSelectionOf(
      mockPointerEvent('click', Vec2.Zero, bindingAdd, mockDom),
      new Set([2]),
    )
    // The frame is opened again: its line comes back, not selected beside the other scope's node.
    present.add(1)
    expect([...selection.selected.value]).toEqual([2])
  })
  app.unmount()
})

test.each`
  moved | expected
  ${2}  | ${[1]}
  ${1}  | ${[1]}
`(
  'an element that changes scope while selected: the selection keeps the scope of its first element ($moved moves)',
  async ({ moved, expected }) => {
    const [, app] = await appWithSetup(() => {
      const rects = new Map([
        [1, Rect.FromBounds(1, 1, 10, 10)],
        [2, Rect.FromBounds(20, 1, 30, 10)],
        [3, Rect.FromBounds(40, 1, 50, 10)],
      ])
      const mockDom = document.createElement('div')
      vi.spyOn(mockDom, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 500, 300))
      const navigator = useNavigator(ref(mockDom), useGlobalKeyboard(provideGlobalEventRegistry()))
      // A line re-indented into a frame's lambda (by another client, or in the code editor)
      // keeps its id and changes scope.
      const inFrame = shallowReactive(new Set<number>())
      const selection = useSelection(navigator, rects, {
        scopeOf: (id) => (inFrame.has(id) ? 'frame' : 'method'),
      })
      selection.setSelection(new Set([1, 2]))
      inFrame.add(moved)
      expect([...selection.selected.value]).toEqual(expected)
      expect(selection.isSelected(moved === 2 ? 2 : 1)).toBe(moved !== 2)
      // Another element of the first one's scope still joins it.
      if (moved === 1) inFrame.add(3)
      selection.handleSelectionOf(
        mockPointerEvent('click', Vec2.Zero, bindingAdd, mockDom),
        new Set([3]),
      )
      expect([...selection.selected.value]).toEqual([...expected, 3])
    })
    app.unmount()
  },
)

test('while a brush is dragged, the committed selection keeps to the scope of its first element', async () => {
  const [test, app] = await appWithSetup(async () => {
    const rects = new Map([
      [1, Rect.FromBounds(1, 1, 10, 10)],
      [2, Rect.FromBounds(20, 1, 30, 10)],
    ])
    const mockDom = document.createElement('div')
    vi.spyOn(mockDom, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 500, 300))
    const navigator = useNavigator(ref(mockDom), useGlobalKeyboard(provideGlobalEventRegistry()))
    const inFrame = shallowReactive(new Set<number>())
    const selection = useSelection(navigator, rects, {
      scopeOf: (id) => (inFrame.has(id) ? 'frame' : 'method'),
      // The brush below starts in the method.
      scopeAt: () => 'method',
    })
    selection.setSelection(new Set([1, 2]))
    // 2 is re-indented into a frame's lambda, keeping its id: only 1 is selected.
    inFrame.add(2)
    expect(selection.isSoleSelection(1)).toBe(true)
    await nextTick()
    const binding = bindingAdd
    mockDom.dispatchEvent(mockPointerEvent('pointerdown', new Vec2(100, 100), binding, mockDom))
    mockDom.dispatchEvent(mockPointerEvent('pointermove', new Vec2(100, 100), binding, mockDom))
    mockDom.dispatchEvent(mockPointerEvent('pointermove', new Vec2(120, 120), binding, mockDom))
    expect(selection.isChanging.value).toBe(true)
    expect([...selection.committedSelection.value]).toEqual([1])
    expect(selection.isSoleSelection(1)).toBe(true)
    mockDom.dispatchEvent(mockPointerEvent('pointerup', new Vec2(120, 120), binding, mockDom))
    expect([...selection.selected.value]).toEqual([1])
  })
  await test
  app.unmount()
})

describe('hover tracking with an edge dragged', () => {
  /** `<div data-port="outer"><div data-port="inner"><span/></div></div>` in the document. */
  function portsInDocument() {
    const outer = document.createElement('div')
    outer.dataset.port = 'outer'
    const inner = document.createElement('div')
    inner.dataset.port = 'inner'
    const leaf = document.createElement('span')
    inner.appendChild(leaf)
    outer.appendChild(inner)
    document.body.appendChild(outer)
    return { leaf, remove: () => outer.remove() }
  }

  test.each`
    drawn                 | accepting             | hovered      | refused
    ${['outer', 'inner']} | ${['outer', 'inner']} | ${'inner'}   | ${undefined}
    ${['outer', 'inner']} | ${['outer']}          | ${undefined} | ${'inner'}
    ${['outer']}          | ${['outer']}          | ${'outer'}   | ${undefined}
    ${['outer']}          | ${[]}                 | ${undefined} | ${'outer'}
    ${[]}                 | ${[]}                 | ${undefined} | ${undefined}
  `(
    'drawn $drawn, accepting $accepting: hovered $hovered, refused $refused',
    ({ drawn, accepting, hovered, refused }) => {
      const { leaf, remove } = portsInDocument()
      const [hover, app] = appWithSetup(() =>
        useGraphHover(
          (port) => drawn.includes(port),
          (port) => drawn.includes(port) && accepting.includes(port),
        ),
      )
      leaf.dispatchEvent(new Event('pointerover', { bubbles: true }))
      // The innermost drawn port decides: one that refuses the value is not passed over for a port
      // around it (that would put the value somewhere else than where it is dropped).
      expect(hover.hoveredPort.value).toBe(hovered)
      expect(hover.isDropRefused.value).toBe(refused != null)
      app.unmount()
      remove()
    },
  )
})
