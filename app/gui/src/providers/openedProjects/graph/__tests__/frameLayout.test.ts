import { Rect } from '@/util/data/rect'
import { Vec2 } from '@/util/data/vec2'
import { expect, test } from 'vitest'
import { DEFAULT_BODY_NODE_SIZE, FRAME_MARGIN_TOP, chipWidth, layoutFrame } from '../frameLayout'

const HOST = new Rect(new Vec2(100, 50), new Vec2(180, 32))

test('the frame hangs below its host, as wide as it at least', () => {
  const layout = layoutFrame({ hostBox: HOST, inputNames: ['item'], body: [] })
  expect(layout.rect.left).toBe(HOST.left)
  expect(layout.rect.top).toBe(HOST.bottom + FRAME_MARGIN_TOP)
  expect(layout.rect.width).toBeGreaterThanOrEqual(HOST.width)
})

test('inputs sit in a row, body nodes are stacked below them, the output port is under the last', () => {
  const sizes = [new Vec2(150, 32), new Vec2(120, 40)]
  const layout = layoutFrame({
    hostBox: HOST,
    inputNames: ['accumulator', 'item'],
    body: sizes.map((size) => ({ size, framePosition: undefined })),
  })
  const [first, second] = layout.inputs
  expect(first!.width).toBe(chipWidth('accumulator'))
  expect(second!.top).toBe(first!.top)
  expect(second!.left).toBeGreaterThan(first!.right)
  expect(first!.top).toBeGreaterThan(layout.stepperPos.y)

  const [top, bottom] = layout.body
  expect(top!.y).toBeGreaterThan(first!.bottom)
  expect(bottom!.x).toBe(top!.x)
  expect(bottom!.y).toBeGreaterThan(top!.y + sizes[0]!.y)
  expect(layout.outputPort.y).toBe(layout.rect.bottom)
  expect(layout.outputPort.y).toBeGreaterThan(bottom!.y + sizes[1]!.y)
  expect(layout.outputPort.x).toBe(bottom!.x + sizes[1]!.x / 2)
})

test('an unmeasured body node takes the default size', () => {
  const layout = layoutFrame({
    hostBox: HOST,
    inputNames: ['item'],
    body: [
      { size: undefined, framePosition: undefined },
      { size: undefined, framePosition: undefined },
    ],
  })
  expect(layout.body[1]!.y - layout.body[0]!.y).toBeGreaterThan(DEFAULT_BODY_NODE_SIZE.y)
})

test('a body node with a saved position is placed relative to the frame', () => {
  const layout = layoutFrame({
    hostBox: HOST,
    inputNames: ['item'],
    body: [
      { size: new Vec2(100, 32), framePosition: new Vec2(300, 120) },
      { size: new Vec2(100, 32), framePosition: undefined },
    ],
  })
  expect(layout.body[0]).toEqual(layout.rect.pos.add(new Vec2(300, 120)))
  expect(layout.rect.right).toBeGreaterThanOrEqual(layout.body[0]!.x + 100)
})
