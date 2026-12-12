import { Rect } from '@/util/data/rect'
import { Vec2 } from '@/util/data/vec2'
import { expect, test } from 'vitest'
import {
  DEFAULT_BODY_NODE_SIZE,
  FRAME_PADDING_X,
  HOST_MESSAGE_GAP,
  HOST_VISUALIZATION_GAP,
  NODE_MESSAGE_GAP,
  NODE_MESSAGE_HEIGHT,
  STEPPER_HEIGHT,
  chipWidth,
  hostBoxSize,
  layoutFrame,
} from '../frameLayout'

const HOST = new Rect(new Vec2(100, 50), new Vec2(180, 32))

test("the frame is attached to its host: the node sits in the frame's top-left corner", () => {
  const layout = layoutFrame({ hostNode: HOST, inputNames: ['item'], body: [] })
  // The frame's top and left edges are the node's: the node is the frame's header.
  expect(layout.rect.top).toBe(HOST.top)
  expect(layout.rect.left).toBe(HOST.left)
  // The node, a gap and the call picker fit on one row.
  expect(layout.rect.right).toBeGreaterThanOrEqual(HOST.right + FRAME_PADDING_X + 150)
  // The picker's row is centred on the node.
  expect(layout.controlsTop + STEPPER_HEIGHT / 2).toBe(HOST.center().y)
  // The chips are below the node, clear of the host's component menu, which hangs below the
  // node's left end (some 32px wide).
  const [chip] = layout.inputs
  expect(chip!.top).toBeGreaterThan(HOST.bottom)
  expect(chip!.left - layout.rect.left).toBeGreaterThanOrEqual(40)
})

test("the output port is on the frame's bottom edge, at the x of the node's own port", () => {
  const layout = layoutFrame({
    hostNode: HOST,
    inputNames: ['item'],
    body: [{ size: new Vec2(150, 32) }],
  })
  // Nothing in the frame reaches the port: the return chip is clear of the bottom edge.
  expect(layout.returnChip.bottom).toBeLessThan(layout.rect.bottom)
})

test('a wide host widens its frame', () => {
  const wide = new Rect(new Vec2(100, 50), new Vec2(600, 32))
  const layout = layoutFrame({ hostNode: wide, inputNames: ['item'], body: [] })
  expect(layout.rect.right).toBeGreaterThanOrEqual(wide.right + FRAME_PADDING_X)
})

test("a tall host's frame starts at its top, the picker centred on it, its content below it", () => {
  const tall = new Rect(new Vec2(100, 50), new Vec2(180, 120))
  const layout = layoutFrame({ hostNode: tall, inputNames: ['item'], body: [] })
  expect(layout.rect.top).toBe(tall.top)
  expect(layout.controlsTop + STEPPER_HEIGHT / 2).toBe(tall.center().y)
  expect(layout.inputs[0]!.top).toBeGreaterThan(tall.bottom)
})

test('inputs sit in a row, body nodes are stacked below them, the return chip is under the last', () => {
  const sizes = [new Vec2(150, 32), new Vec2(120, 40)]
  const layout = layoutFrame({
    hostNode: HOST,
    inputNames: ['accumulator', 'item'],
    body: sizes.map((size) => ({ size })),
  })
  const [first, second] = layout.inputs
  expect(first!.width).toBe(chipWidth('accumulator'))
  expect(second!.top).toBe(first!.top)
  expect(second!.left).toBeGreaterThan(first!.right)
  expect(first!.top).toBeGreaterThan(HOST.bottom)

  const [top, bottom] = layout.body
  expect(top!.y).toBeGreaterThan(first!.bottom)
  expect(bottom!.x).toBe(top!.x)
  expect(bottom!.y).toBeGreaterThan(top!.y + sizes[0]!.y)
  // The return chip is under the last body node, centred on it, inside the frame's bottom padding.
  expect(layout.returnChip.top).toBeGreaterThan(bottom!.y + sizes[1]!.y)
  expect(layout.returnChip.center().x).toBe(bottom!.x + sizes[1]!.x / 2)
  expect(layout.returnChip.width).toBe(chipWidth('return'))
  expect(layout.returnChip.bottom).toBeLessThan(layout.rect.bottom)
})

test('an unmeasured body node takes the default size', () => {
  const layout = layoutFrame({
    hostNode: HOST,
    inputNames: ['item'],
    body: [{ size: undefined }, { size: undefined }],
  })
  expect(layout.body[1]!.y - layout.body[0]!.y).toBeGreaterThan(DEFAULT_BODY_NODE_SIZE.y)
})

test("the host's message hangs below the frame, and its visualization below that", () => {
  const without = layoutFrame({ hostNode: HOST, inputNames: ['item'], body: [] })
  const withMessage = layoutFrame({
    hostNode: HOST,
    hostMessage: true,
    inputNames: ['item'],
    body: [],
  })
  // The message does not move the frame.
  expect(withMessage.rect).toEqual(without.rect)
  expect(withMessage.returnChip).toEqual(without.returnChip)
  // It hangs under the frame as a message hangs under a node (clear of the port band).
  expect(HOST_MESSAGE_GAP).toBe(NODE_MESSAGE_GAP)
  expect(withMessage.hostMessageTop).toBe(withMessage.rect.bottom + HOST_MESSAGE_GAP)
  // The visualization is below the frame, and below the message when there is one.
  expect(without.hostVisualizationTop).toBe(without.rect.bottom + HOST_VISUALIZATION_GAP)
  expect(withMessage.hostVisualizationTop).toBe(
    withMessage.hostMessageTop + NODE_MESSAGE_HEIGHT + HOST_VISUALIZATION_GAP,
  )
  // What is above the visualization: the bottom of the frame, or of the message.
  expect(without.bottom).toBe(without.rect.bottom)
  expect(withMessage.bottom).toBe(withMessage.hostMessageTop + NODE_MESSAGE_HEIGHT)
})

test('the frame contains the message of a body node, and the return chip is below it', () => {
  const size = new Vec2(150, 32)
  const messageWidth = 640
  const layout = layoutFrame({
    hostNode: HOST,
    inputNames: ['item'],
    body: [
      { size, hasMessage: true, messageWidth },
      { size, hasMessage: true, messageWidth },
    ],
  })
  const [first, second] = layout.body
  const messageBottom = (node: Vec2) => node.y + size.y + NODE_MESSAGE_GAP + NODE_MESSAGE_HEIGHT
  // The message of the first line is clear of the second line.
  expect(second!.y).toBeGreaterThan(messageBottom(first!))
  // The frame reaches under and to the right of the last message, and the chip is below it.
  expect(layout.rect.bottom).toBeGreaterThan(messageBottom(second!))
  expect(layout.returnChip.top).toBeGreaterThan(messageBottom(second!))
  expect(layout.rect.right).toBeGreaterThan(second!.x + messageWidth)
  expect(layout.rect.bottom).toBeGreaterThan(layout.returnChip.bottom)
})

test('a body node without a message reserves no room for one', () => {
  const size = new Vec2(150, 32)
  const plain = layoutFrame({
    hostNode: HOST,
    inputNames: ['item'],
    body: [{ size }],
  })
  const withFlagOff = layoutFrame({
    hostNode: HOST,
    inputNames: ['item'],
    body: [{ size, hasMessage: false, messageWidth: 600 }],
  })
  expect(withFlagOff.rect.size).toEqual(plain.rect.size)
})

test("a host's box includes a message wider than its frame, with the frame open only", () => {
  const frame = {
    rect: new Rect(new Vec2(0, 100), new Vec2(300, 200)),
    bottom: 340,
    hostVisualizationTop: 350,
  }
  const base = {
    nodeSize: new Vec2(160, 32),
    nodeTop: 100,
    visualizationWidth: 0,
    visualizationHeight: 0,
    frame,
  }
  expect(hostBoxSize({ ...base, messageWidth: undefined })).toEqual(new Vec2(300, 240))
  expect(hostBoxSize({ ...base, messageWidth: 200 }).x).toBe(300)
  expect(hostBoxSize({ ...base, messageWidth: 520 })).toEqual(new Vec2(520, 240))
  // Closed, the message is the node's own business (it hangs under the node).
  expect(hostBoxSize({ ...base, frame: undefined, messageWidth: 520 })).toEqual(new Vec2(160, 32))
})
