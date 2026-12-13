import { Rect } from '@/util/data/rect'
import { Vec2 } from '@/util/data/vec2'
import { expect, test } from 'vitest'
import {
  BODY_TOP_GAP,
  CHIP_HEIGHT,
  CONTROLS_GAP,
  DEFAULT_BODY_NODE_SIZE,
  FRAME_ARROW_ROOM,
  FRAME_GRIP_OUTSET,
  FRAME_GRIP_SIZE,
  FRAME_PADDING_X,
  FRAME_RETURN_INSET,
  FRAME_STEM,
  FRAME_STEM_STAGGER,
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
const frameOf = (extra: Partial<Parameters<typeof layoutFrame>[0]> = {}) =>
  layoutFrame({ hostNode: HOST, inputCount: 1, body: [], ...extra })

test("the frame spans the node's natural width with the arrow, from the node's top and left", () => {
  const layout = frameOf()
  // The node spans the frame: the frame's top and left edges are the node's, and the frame is
  // at least as wide as the node's natural content, with room for the collapse arrow.
  expect(layout.rect.top).toBe(HOST.top)
  expect(layout.rect.left).toBe(HOST.left)
  expect(layout.rect.width).toBeGreaterThanOrEqual(HOST.width + FRAME_ARROW_ROOM)
  // A wide node makes it wider, whatever the bottom row needs.
  const wide = new Rect(new Vec2(100, 50), new Vec2(600, 32))
  expect(frameOf({ hostNode: wide }).rect.width).toBe(600 + FRAME_ARROW_ROOM)
})

test('the parameter chips are in the row: their edges start at the bottom of the node row', () => {
  const layout = frameOf({
    inputCount: 2,
    inputPlaces: [
      { x: 60, width: 48 },
      { x: 120, width: 70 },
    ],
  })
  const [first, second] = layout.inputs
  // Each is a point: the end of the chip's stem, below its bottom centre.
  expect(first!.left).toBe(HOST.left + 60 + 24)
  expect(first!.width).toBe(0)
  expect(second!.left).toBe(HOST.left + 120 + 35)
  expect(second!.width).toBe(0)
  expect(first!.top).toBe(HOST.bottom + FRAME_STEM)
  expect(first!.height).toBe(0)
  // Staggered: the later stem is longer, so the edges turn at different heights.
  expect(second!.bottom).toBe(HOST.bottom + FRAME_STEM + FRAME_STEM_STAGGER)
  expect(layout.inputStems).toEqual([FRAME_STEM, FRAME_STEM + FRAME_STEM_STAGGER])
})

test('the return chip is docked on the frame bottom edge at the right end, inset as the icon is', () => {
  const layout = frameOf({ body: [{ size: new Vec2(150, 32) }] })
  const chip = layout.returnChip
  expect(chip.width).toBe(chipWidth('return'))
  expect(chip.height).toBe(CHIP_HEIGHT)
  // Its bottom edge is the frame's, and its right edge is the icon's inset from the frame's right.
  expect(chip.bottom).toBe(layout.rect.bottom)
  expect(layout.rect.right - chip.right).toBe(FRAME_RETURN_INSET)
  expect(FRAME_RETURN_INSET).toBe(4)
  // The edge from the last body node ends in its top.
  const last = layout.body[0]!
  expect(chip.top).toBeGreaterThan(last.y + 32)
})

test('the call picker is docked on the bottom edge, left of return, centred on it', () => {
  const layout = frameOf()
  const chip = layout.returnChip
  expect(layout.controlsTop + STEPPER_HEIGHT / 2).toBe(chip.center().y)
  // Its place ends a gap left of the return chip, and leaves the frame's left padding.
  expect(layout.rect.right - layout.controlsRight).toBe(chip.left - CONTROLS_GAP)
  expect(layout.rect.right - layout.controlsRight - 210).toBeGreaterThanOrEqual(
    layout.rect.left + FRAME_PADDING_X,
  )
})

test('the body starts below the node row, a gap down for the chip edges, stacked in code order', () => {
  const sizes = [new Vec2(150, 32), new Vec2(120, 40)]
  const layout = frameOf({ body: sizes.map((size) => ({ size })) })
  const [top, bottom] = layout.body
  expect(top!.y).toBeGreaterThan(HOST.bottom)
  expect(top!.y - HOST.bottom).toBe(BODY_TOP_GAP)
  expect(
    frameOf({ inputCount: 3, body: [{ size: new Vec2(150, 32) }] }).body[0]!.y - HOST.bottom,
  ).toBe(BODY_TOP_GAP + 2 * FRAME_STEM_STAGGER)
  // Room for the stem and a turn of the edge below it.
  expect(BODY_TOP_GAP).toBeGreaterThanOrEqual(FRAME_STEM + 30)
  expect(bottom!.x).toBe(top!.x)
  expect(bottom!.y).toBeGreaterThan(top!.y + sizes[0]!.y)
  // The frame is tall enough for the body and the return chip, which is below the last node.
  expect(layout.returnChip.top).toBeGreaterThan(bottom!.y + sizes[1]!.y)
  expect(layout.rect.bottom).toBe(layout.returnChip.bottom)
})

test('a long body makes the frame wider than the node, and never narrower than its content', () => {
  const layout = frameOf({ body: [{ size: new Vec2(900, 32) }] })
  const [only] = layout.body
  expect(layout.rect.right).toBeGreaterThanOrEqual(only!.x + 900 + FRAME_PADDING_X)
})

test("the frame is the larger of what fits its content and the user's size", () => {
  const fit = frameOf()
  expect(fit.contentSize.x).toBe(fit.rect.width)
  expect(fit.contentSize.y).toBe(fit.rect.height)
  // Larger in one direction: that one grows, the other stays; return and the picker stay docked.
  const wider = frameOf({ userSize: { width: fit.rect.width + 200, height: 10 } })
  expect(wider.rect.width).toBe(fit.rect.width + 200)
  expect(wider.rect.height).toBe(fit.rect.height)
  expect(wider.rect.right - wider.returnChip.right).toBe(FRAME_RETURN_INSET)
  const taller = frameOf({ userSize: { width: 10, height: fit.rect.height + 120 } })
  expect(taller.rect.width).toBe(fit.rect.width)
  expect(taller.rect.height).toBe(fit.rect.height + 120)
  expect(taller.returnChip.bottom).toBe(taller.rect.bottom)
  expect(taller.controlsTop + STEPPER_HEIGHT / 2).toBe(taller.returnChip.center().y)
  // Never below the content-fit size, whatever the user's size says.
  const smaller = frameOf({ userSize: { width: 20, height: 20 } })
  expect(smaller.rect.size).toEqual(fit.rect.size)
})

test("the resize grip hangs out of the corner by the return chip's inset: return cannot cover it", () => {
  // The part of the grip inside the frame is as wide as the return chip's inset.
  expect(FRAME_GRIP_SIZE - FRAME_GRIP_OUTSET).toBe(FRAME_RETURN_INSET)
})

test('an unmeasured body node takes the default size', () => {
  const layout = layoutFrame({
    hostNode: HOST,
    inputCount: 1,
    body: [{ size: undefined }, { size: undefined }],
  })
  expect(layout.body[1]!.y - layout.body[0]!.y).toBeGreaterThan(DEFAULT_BODY_NODE_SIZE.y)
})

test("the host's message hangs below the frame, and its visualization below that", () => {
  const without = layoutFrame({ hostNode: HOST, inputCount: 1, body: [] })
  const withMessage = layoutFrame({
    hostNode: HOST,
    hostMessage: true,
    inputCount: 1,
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
    inputCount: 1,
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
  expect(layout.rect.bottom).toBe(layout.returnChip.bottom)
})

test('a body node without a message reserves no room for one', () => {
  const size = new Vec2(150, 32)
  const plain = layoutFrame({
    hostNode: HOST,
    inputCount: 1,
    body: [{ size }],
  })
  const withFlagOff = layoutFrame({
    hostNode: HOST,
    inputCount: 1,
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
