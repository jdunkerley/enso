/** @file The resize handles report the end of a drag, also when they go mid-drag or the window loses focus. */
import type { BoundsSet } from '@/util/data/rect'
import type { Vec2 } from '@/util/data/vec2'
import { mount } from '@vue/test-utils'
import { describe, expect, test } from 'vitest'
import ResizeHandles from '../ResizeHandles.vue'

/** Mounts the handles with a listener, as a parent would, so that what reaches it is recorded. */
function mountHandles() {
  const reported: BoundsSet[] = []
  const movements: number[] = []
  const wrapper = mount(ResizeHandles, {
    props: {
      left: true,
      right: true,
      bottom: true,
      'onUpdate:resizing': (resizing: BoundsSet) => reported.push(resizing),
      'onUpdate:movement': (delta: Vec2) => movements.push(delta.x),
    },
    attachTo: document.body,
  })
  return { wrapper, reported, movements }
}

describe('ResizeHandles', () => {
  test('reports the end of a drag when unmounted while a handle is held', async () => {
    const { wrapper, reported } = mountHandles()
    await wrapper.get('.ResizeHandle.left').trigger('pointerdown', { buttons: 1, pointerId: 1 })
    expect(reported).toEqual([{ left: true, right: false, top: false, bottom: false }])
    wrapper.unmount()
    expect(reported).toEqual([{ left: true, right: false, top: false, bottom: false }, {}])
  })

  test('reports nothing more when unmounted with no drag, or after a finished one', async () => {
    const idle = mountHandles()
    idle.wrapper.unmount()
    expect(idle.reported).toEqual([])

    const finished = mountHandles()
    const handle = finished.wrapper.get('.ResizeHandle.bottom')
    // jsdom has no pointer capture.
    handle.element.releasePointerCapture = () => {}
    await handle.trigger('pointerdown', { buttons: 1, pointerId: 1 })
    await handle.trigger('pointerup', { pointerId: 1 })
    finished.wrapper.unmount()
    expect(finished.reported).toEqual([{ left: false, right: false, top: false, bottom: true }, {}])
  })

  test('ends a drag when the window loses focus; what moves after that is no part of it', async () => {
    const { wrapper, reported, movements } = mountHandles()
    const handle = wrapper.get('.ResizeHandle.right')
    handle.element.releasePointerCapture = () => {}
    const at = (clientX: number) => ({ buttons: 1, pointerId: 1, clientX })
    await handle.trigger('pointerdown', at(100))
    await handle.trigger('pointermove', at(110))
    window.dispatchEvent(new Event('blur'))
    expect(reported).toEqual([{ left: false, right: true, top: false, bottom: false }, {}])
    await handle.trigger('pointermove', at(150))
    await handle.trigger('pointerup', { pointerId: 1, clientX: 150 })
    expect(movements).toEqual([10])
    expect(reported).toHaveLength(2)
    // The next drag is one like any other.
    await handle.trigger('pointerdown', at(150))
    expect(reported).toHaveLength(3)
    wrapper.unmount()
    window.dispatchEvent(new Event('blur'))
    expect(reported).toHaveLength(4)
  })
})
