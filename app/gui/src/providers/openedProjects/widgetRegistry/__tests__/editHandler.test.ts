import { proxyRefs } from '$/utils/reactivity'
import { InteractionHandler } from '@/providers/interactionHandler'
import type { PortId } from '@/providers/portInfo'
import { useCurrentEdit, type CurrentEdit } from '@/providers/widgetTree'
import { expect, test, vi, type Mock } from 'vitest'
import { assert } from 'ydoc-shared/util/assert'
import { WidgetEditHandler, type WidgetEditHooks, type WidgetInstanceId } from '../editHandler'

type HandlerMap = Map<
  string,
  { handler: WidgetEditHandler; interaction: WidgetEditHooks & Record<string, Mock> }
>

// If widget's name is a prefix of another widget's name, then it is its ancestor.
// The ancestor with longest name is a direct parent.
function editHandlerTree(
  widgets: string[],
  interactionHandler: InteractionHandler,
  createInteraction: (name: PortId) => WidgetEditHooks & Record<string, Mock>,
  currentEditCtx: CurrentEdit | undefined,
): HandlerMap {
  const handlers: HandlerMap = new Map()
  for (const id of widgets) {
    let parent: string | undefined
    for (const [otherId] of handlers) {
      if (id.startsWith(otherId) && otherId.length > (parent?.length ?? -1)) parent = otherId
    }
    const portId = id as PortId
    const interaction = createInteraction(portId)
    const handler = WidgetEditHandler.NewRaw(
      () => 'widget-instance-id' as WidgetInstanceId,
      () => portId,
      () => (parent ? handlers.get(parent)?.handler : undefined),
      interaction,
      currentEditCtx,
      interactionHandler,
    )
    handlers.set(id, { handler: handler.value, interaction })
  }
  return handlers
}

test.each`
  widgets                     | edited   | expectedPropagation
  ${['A']}                    | ${'A'}   | ${['A']}
  ${['A', 'A1', 'B']}         | ${'A1'}  | ${['A', 'A1']}
  ${['A', 'A1', 'A2']}        | ${'A2'}  | ${['A', 'A2']}
  ${['A', 'A1', 'A11']}       | ${'A1'}  | ${['A', 'A1']}
  ${['A', 'A1', 'A11']}       | ${'A11'} | ${['A', 'A1', 'A11']}
  ${['A', 'A1', 'A2', 'A21']} | ${'A21'} | ${['A', 'A2', 'A21']}
`(
  'Edit interaction propagation starting from $edited in $widgets tree',
  ({ widgets, edited, expectedPropagation }) => {
    const interactionHandler = new InteractionHandler()
    const currentEditCtx = proxyRefs(useCurrentEdit())
    const handlers = editHandlerTree(
      widgets,
      interactionHandler,
      () => ({
        start: vi.fn(),
        edit: vi.fn(),
        end: vi.fn(),
        cancel: vi.fn(),
      }),
      currentEditCtx,
    )
    const expectedPropagationSet = new Set(expectedPropagation)
    const checkCallbackCall = (callback: string, ...args: any[]) => {
      for (const [id, { interaction }] of handlers) {
        if (expectedPropagationSet.has(id)) {
          expect(interaction[callback]).toHaveBeenCalledWith(...args)
        } else {
          expect(interaction[callback]).not.toHaveBeenCalled()
        }
        interaction[callback]?.mockClear()
      }
    }

    const editedHandler = handlers.get(edited)
    assert(editedHandler != null)

    editedHandler.handler.start()
    expect(currentEditCtx.currentEdit).toBe(editedHandler.handler)
    checkCallbackCall('start', edited)
    const handlersActive = [...handlers]
      .filter(([_id, { handler }]) => handler.isActive())
      .map(([id]) => id)
    expect(handlersActive.sort()).toEqual([...expectedPropagationSet].sort())

    editedHandler.handler.edit('13')
    checkCallbackCall('edit', edited, '13')

    for (const ended of expectedPropagation) {
      const endedHandler = handlers.get(ended)?.handler

      editedHandler.handler.start()
      expect(currentEditCtx.currentEdit).toBe(editedHandler.handler)
      expect(editedHandler.handler.isActive()).toBeTruthy()
      endedHandler?.end()
      expect(currentEditCtx.currentEdit).toBeUndefined()
      checkCallbackCall('end', ended)
      expect(editedHandler.handler.isActive()).toBeFalsy()

      editedHandler.handler.start()
      expect(currentEditCtx.currentEdit).toBe(editedHandler.handler)
      expect(editedHandler.handler.isActive()).toBeTruthy()
      endedHandler?.cancel()
      expect(currentEditCtx.currentEdit).toBeUndefined()
      checkCallbackCall('cancel')
      expect(editedHandler.handler.isActive()).toBeFalsy()
    }

    editedHandler.handler.start()
    expect(currentEditCtx.currentEdit).toBe(editedHandler.handler)
    expect(editedHandler.handler.isActive()).toBeTruthy()
    interactionHandler.setCurrent(undefined)
    expect(currentEditCtx.currentEdit).toBeUndefined()
    checkCallbackCall('end', undefined)
    expect(editedHandler.handler.isActive()).toBeFalsy()
  },
)

test.each`
  name                                | widgets               | edited   | propagatingHandlers | nonPropagatingHandlers | expectedHandlerCalls
  ${'Propagating'}                    | ${['A', 'A1']}        | ${'A1'}  | ${['A', 'A1']}      | ${[]}                  | ${['A', 'A1']}
  ${'Parent edited'}                  | ${['A', 'A1']}        | ${'A'}   | ${['A', 'A1']}      | ${[]}                  | ${['A']}
  ${'Not propagating'}                | ${['A', 'A1']}        | ${'A1'}  | ${['A1']}           | ${['A']}               | ${['A']}
  ${'Child only'}                     | ${['A', 'A1']}        | ${'A1'}  | ${['A1']}           | ${[]}                  | ${['A1']}
  ${'Skipping handler without click'} | ${['A', 'A1', 'A12']} | ${'A12'} | ${['A', 'A12']}     | ${[]}                  | ${['A', 'A12']}
  ${'Stopping propagation'}           | ${['A', 'A1', 'A12']} | ${'A12'} | ${['A', 'A12']}     | ${['A1']}              | ${['A', 'A1']}
`(
  'Handling clicks in WidgetEditHandlers case $name',
  ({ widgets, edited, propagatingHandlers, nonPropagatingHandlers, expectedHandlerCalls }) => {
    const event = new MouseEvent('pointerdown') as PointerEvent
    const interactionHandler = new InteractionHandler()

    const propagatingHandlersSet = new Set(propagatingHandlers)
    const nonPropagatingHandlersSet = new Set(nonPropagatingHandlers)
    const expectedHandlerCallsSet = new Set(expectedHandlerCalls)

    const handlers = editHandlerTree(
      widgets,
      interactionHandler,
      (id) =>
        propagatingHandlersSet.has(id) ?
          {
            pointerdown: vi.fn((e) => {
              expect(e).toBe(event)
              return false
            }),
          }
        : nonPropagatingHandlersSet.has(id) ?
          {
            pointerdown: vi.fn((e) => {
              expect(e).toBe(event)
            }),
          }
        : {},
      undefined,
    )
    handlers.get(edited)?.handler.start()
    interactionHandler.handlePointerDown(event)
    const handlersCalled = new Set<string>()
    for (const [id, { interaction }] of handlers)
      if ((interaction.pointerdown as Mock | undefined)?.mock.lastCall) handlersCalled.add(id)
    expect([...handlersCalled].sort()).toEqual([...expectedHandlerCallsSet].sort())
  },
)

test('Canceling inside a widget that outlives its children leaves it active', () => {
  const interactionHandler = new InteractionHandler()
  const handlers = editHandlerTree(
    ['A', 'A1', 'A11', 'A111'],
    interactionHandler,
    (name) => ({
      cancel: vi.fn(),
      childEnded: vi.fn(),
      ...(name === 'A' || name === 'A11' ? { outlivesChildren: true as never } : {}),
    }),
    undefined,
  )
  const active = () =>
    [...handlers].filter(([, { handler }]) => handler.isActive()).map(([name]) => name)
  const handler = (name: string) => handlers.get(name)!.handler
  handler('A111').start()
  expect(active()).toEqual(['A', 'A1', 'A11', 'A111'])
  // By a widget inside: up to the nearest that outlives it.
  handler('A111').cancel()
  expect(active()).toEqual(['A', 'A1', 'A11'])
  handler('A11').cancel()
  expect(active()).toEqual(['A'])
  // By Escape: the innermost first, one at a time.
  handler('A111').start()
  expect(interactionHandler.cancelAll()).toBe(true)
  expect(active()).toEqual(['A', 'A1', 'A11'])
  expect(interactionHandler.cancelAll()).toBe(true)
  expect(active()).toEqual(['A'])
  expect(handlers.get('A')!.interaction.cancel).not.toHaveBeenCalled()
  expect(interactionHandler.cancelAll()).toBe(true)
  expect(active()).toEqual([])
  expect(handlers.get('A')!.interaction.cancel).toHaveBeenCalledOnce()
  expect(interactionHandler.cancelAll()).toBe(false)
})
