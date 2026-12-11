import { Rect } from '@/util/data/rect'
import { Vec2 } from '@/util/data/vec2'
import { expect, test } from 'vitest'
import {
  DEFAULT_BODY_NODE_SIZE,
  FRAME_MARGIN_TOP,
  NODE_MESSAGE_GAP,
  NODE_MESSAGE_HEIGHT,
  chipWidth,
  layoutFrame,
} from '../frameLayout'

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

test('a saved position outside the frame is clamped, and the frame contains all its parts', () => {
  // Metadata from when the line was an ordinary node, say: negative, or far away.
  for (const saved of [new Vec2(-500, -300), new Vec2(2000, 1500), new Vec2(0, 0)]) {
    const size = new Vec2(100, 32)
    const layout = layoutFrame({
      hostBox: HOST,
      inputNames: ['accumulator', 'item'],
      body: [
        { size, framePosition: saved },
        { size: new Vec2(120, 40), framePosition: undefined },
      ],
    })
    const contains = (rect: Rect) =>
      rect.left >= layout.rect.left &&
      rect.top >= layout.rect.top &&
      rect.right <= layout.rect.right &&
      rect.bottom <= layout.rect.bottom
    const [savedNode, stacked] = layout.body
    expect(contains(new Rect(savedNode!, size))).toBe(true)
    expect(contains(new Rect(stacked!, new Vec2(120, 40)))).toBe(true)
    for (const chip of layout.inputs) expect(contains(chip)).toBe(true)
    // Inside the padding, below the chips: it covers neither the border, the stepper nor a chip.
    expect(savedNode!.x).toBeGreaterThan(layout.rect.left)
    for (const chip of layout.inputs) expect(savedNode!.y).toBeGreaterThan(chip.bottom)
  }
})

test('the frame hangs below the message of the host, never over it', () => {
  const without = layoutFrame({ hostBox: HOST, inputNames: ['item'], body: [] })
  const withMessage = layoutFrame({
    hostBox: HOST,
    hostMessage: true,
    inputNames: ['item'],
    body: [],
  })
  // The message sits under the host's box, after a gap, and is `NODE_MESSAGE_HEIGHT` tall.
  const messageBottom = HOST.bottom + NODE_MESSAGE_GAP + NODE_MESSAGE_HEIGHT
  expect(withMessage.rect.top).toBeGreaterThanOrEqual(messageBottom)
  expect(withMessage.rect.top).toBe(messageBottom + FRAME_MARGIN_TOP)
  // Everything in the frame moves down by the same amount.
  const shift = withMessage.rect.top - without.rect.top
  expect(shift).toBeGreaterThan(0)
  expect(withMessage.stepperPos.y - without.stepperPos.y).toBe(shift)
  expect(withMessage.inputs[0]!.top - without.inputs[0]!.top).toBe(shift)
  expect(withMessage.outputPort.y - without.outputPort.y).toBe(shift)
  expect(withMessage.rect.height).toBe(without.rect.height)
})

test('the frame contains the message of a body node, and the output port is below it', () => {
  const size = new Vec2(150, 32)
  const messageWidth = 640
  const layout = layoutFrame({
    hostBox: HOST,
    inputNames: ['item'],
    body: [
      { size, framePosition: undefined, hasMessage: true, messageWidth },
      { size, framePosition: undefined, hasMessage: true, messageWidth },
    ],
  })
  const [first, second] = layout.body
  const messageBottom = (node: Vec2) => node.y + size.y + NODE_MESSAGE_GAP + NODE_MESSAGE_HEIGHT
  // The message of the first line is clear of the second line.
  expect(second!.y).toBeGreaterThan(messageBottom(first!))
  // The frame reaches under and to the right of the last message, and the port is below it.
  expect(layout.rect.bottom).toBeGreaterThan(messageBottom(second!))
  expect(layout.outputPort.y).toBeGreaterThan(messageBottom(second!))
  expect(layout.rect.right).toBeGreaterThan(second!.x + messageWidth)
  expect(layout.rect.bottom).toBe(layout.outputPort.y)
})

test('a body node without a message reserves no room for one', () => {
  const size = new Vec2(150, 32)
  const plain = layoutFrame({
    hostBox: HOST,
    inputNames: ['item'],
    body: [{ size, framePosition: undefined }],
  })
  const withFlagOff = layoutFrame({
    hostBox: HOST,
    inputNames: ['item'],
    body: [{ size, framePosition: undefined, hasMessage: false, messageWidth: 600 }],
  })
  expect(withFlagOff.rect.size).toEqual(plain.rect.size)
})
