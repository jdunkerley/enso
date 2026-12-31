import { Rect } from '@/util/data/rect'
import { Vec2 } from '@/util/data/vec2'
import { describe, expect, test } from 'vitest'
import {
  BODY_LEFT,
  BODY_PUSH_GAP,
  BODY_ROW_HEIGHT,
  BODY_TOP_GAP,
  CHIP_HEIGHT,
  CONTROLS_GAP,
  DEFAULT_BODY_NODE_SIZE,
  FRAME_CORNER_RADIUS,
  FRAME_PADDING_X,
  FRAME_RETURN_INSET,
  HOST_MESSAGE_GAP,
  INPUT_BUTTON_RADIUS,
  INPUT_BUTTON_STEM,
  INPUT_PORT_BAND_DEPTH,
  INPUT_PORT_BAND_RISE,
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
  expect(layout.rect.width).toBeGreaterThanOrEqual(HOST.width)
  // A wide node makes it wider, whatever the bottom row needs.
  const wide = new Rect(new Vec2(100, 50), new Vec2(600, 32))
  expect(frameOf({ hostNode: wide }).rect.width).toBe(600)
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
  // Each is a point: the chip's bottom centre, on the bottom edge of the node's row. No stem: the
  // edge is one curve from there.
  expect(first!.left).toBe(HOST.left + 60 + 24)
  expect(first!.width).toBe(0)
  expect(second!.left).toBe(HOST.left + 120 + 35)
  expect(second!.width).toBe(0)
  expect(first!.top).toBe(HOST.bottom)
  expect(first!.height).toBe(0)
  expect(second!.top).toBe(HOST.bottom)
  // The chips' columns in the row.
  expect(layout.inputChips[1]).toEqual(
    new Rect(new Vec2(HOST.left + 120, HOST.top), new Vec2(70, 32)),
  )
})

test("each parameter's add button hangs straight down under its chip's left end, above the first body node", () => {
  const layout = frameOf({
    inputCount: 2,
    inputPlaces: [
      { x: 60, width: 48 },
      { x: 112, width: 48 },
    ],
    body: [{ size: new Vec2(150, 32) }],
  })
  const [first, second] = layout.inputButtons
  const [chip0, chip1] = layout.inputChips
  // Under the centre of the chip's left round end, as a component's is under its left end.
  expect(first).toEqual(
    new Vec2(chip0!.left + CHIP_HEIGHT / 2, HOST.bottom + INPUT_BUTTON_STEM + INPUT_BUTTON_RADIUS),
  )
  // Within its own chip's extent: two chips side by side, each button under its own chip.
  for (const [button, chip] of [
    [first!, chip0!],
    [second!, chip1!],
  ] as const) {
    expect(button.x - INPUT_BUTTON_RADIUS).toBeGreaterThanOrEqual(chip.left)
    expect(button.x + INPUT_BUTTON_RADIUS).toBeLessThanOrEqual(chip.right)
  }
  expect(second!.x - first!.x).toBeGreaterThanOrEqual(2 * INPUT_BUTTON_RADIUS)
  // Clear of the edges, which leave the chip's bottom centre downwards (4 px wide), even for the
  // narrowest chip.
  expect(first!.x + INPUT_BUTTON_RADIUS).toBeLessThan(layout.inputs[0]!.left - 2)
  // Smaller than a component's (radius 10) and on a shorter stem (a component's is 55 px).
  expect(INPUT_BUTTON_RADIUS).toBeLessThan(10)
  expect(INPUT_BUTTON_STEM).toBeLessThanOrEqual(55 / 2)
  // Above the first body node and its input arrow (9 px above it).
  expect(first!.y + INPUT_BUTTON_RADIUS).toBeLessThan(layout.body[0]!.y - 9)
})

test("each parameter's port band runs along its chip's bottom edge and below the row, above the button", () => {
  const layout = frameOf({
    inputCount: 2,
    inputPlaces: [
      { x: 60, width: 48 },
      { x: 112, width: 70 },
    ],
  })
  const [band0, band1] = layout.inputBands
  const [chip0, chip1] = layout.inputChips
  // As wide as the chip.
  expect(band0!.left).toBe(chip0!.left)
  expect(band0!.right).toBe(chip0!.right)
  expect(band1!.left).toBe(chip1!.left)
  expect(band1!.right).toBe(chip1!.right)
  // From a little above the row's bottom edge (over the end of the chip, in a row of one line) to
  // below it.
  expect(band0!.top).toBe(HOST.bottom - INPUT_PORT_BAND_RISE)
  expect(band0!.top).toBe(HOST.center().y + CHIP_HEIGHT / 2 - 6)
  expect(band0!.bottom).toBe(HOST.bottom + INPUT_PORT_BAND_DEPTH)
  // The arrow stub under the pointer (its head 6.75 px tall) ends above the button.
  const buttonTop = layout.inputButtons[0]!.y - INPUT_BUTTON_RADIUS
  expect(band0!.bottom + 6.75).toBeLessThan(buttonTop)
})

test('a port band is at the bottom of a tall row, wherever in the row its chip was measured', () => {
  const tall = new Rect(HOST.pos, new Vec2(HOST.width, 96))
  const layout = frameOf({
    hostNode: tall,
    inputCount: 3,
    inputPlaces: [
      { x: 60, width: 48, top: 4 },
      { x: 112, width: 48, top: 36 },
      { x: 164, width: 48 },
    ],
  })
  for (const band of layout.inputBands) {
    expect(band.top).toBe(tall.bottom - INPUT_PORT_BAND_RISE)
    expect(band.bottom).toBe(tall.bottom + INPUT_PORT_BAND_DEPTH)
  }
  // From the top of each chip, which draws it; not known for one that is not measured.
  expect(layout.inputBandTops).toEqual([82, 50, undefined])
})

test('the return chip is docked on the frame bottom edge at the right end, clear of the corner', () => {
  const layout = frameOf({ body: [{ size: new Vec2(150, 32) }] })
  const chip = layout.returnChip
  expect(chip.width).toBe(chipWidth('return'))
  expect(chip.height).toBe(CHIP_HEIGHT)
  // Its bottom edge is the frame's, and its right edge is the inset from the frame's right.
  expect(chip.bottom).toBe(layout.rect.bottom)
  expect(layout.rect.right - chip.right).toBe(FRAME_RETURN_INSET)
  // Past the rounded corner's curve (where the bottom edge is still straight), then the icon's
  // gap: the chip, border included, is inside the frame's outline.
  expect(FRAME_RETURN_INSET).toBe(FRAME_CORNER_RADIUS + 4)
  expect(FRAME_RETURN_INSET).toBe(20)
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
  // However many parameters: their edges start on the row's bottom edge, side by side.
  expect(
    frameOf({ inputCount: 3, body: [{ size: new Vec2(150, 32) }] }).body[0]!.y - HOST.bottom,
  ).toBe(BODY_TOP_GAP)
  // Room for the add buttons under the chips, clear of the first node's arrow.
  expect(BODY_TOP_GAP).toBeGreaterThanOrEqual(INPUT_BUTTON_STEM + 2 * INPUT_BUTTON_RADIUS + 9)
  expect(top!.x - HOST.left).toBe(BODY_LEFT)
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

test("the frame's least width keeps the bottom row: the picker's room, the gap and return", () => {
  // A narrow node and no body: the bottom row is what sets the width.
  const layout = frameOf({ hostNode: new Rect(new Vec2(100, 50), new Vec2(60, 32)) })
  expect(layout.contentSize.x).toBe(
    FRAME_PADDING_X + 210 + CONTROLS_GAP + chipWidth('return') + FRAME_RETURN_INSET,
  )
  // The picker's place still starts inside the left padding, with return where it is docked.
  expect(layout.returnChip.left - CONTROLS_GAP - 210).toBe(layout.rect.left + FRAME_PADDING_X)
})

test('an unmeasured body node takes the default size', () => {
  const layout = layoutFrame({
    hostNode: HOST,
    inputCount: 1,
    body: [{ size: undefined }, { size: undefined }],
  })
  expect(layout.body[1]!.y - layout.body[0]!.y).toBeGreaterThan(DEFAULT_BODY_NODE_SIZE.y)
})

test("the host's message hangs below the frame", () => {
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
  // The bottom of the host's box: the frame's, or the message's.
  expect(without.hostVisualization).toBeUndefined()
  expect(without.outline).toEqual(without.rect)
  expect(without.bottom).toBe(without.rect.bottom)
  expect(withMessage.bottom).toBe(withMessage.hostMessageTop + NODE_MESSAGE_HEIGHT)
})

describe("the host's visualization is attached under the frame: one box", () => {
  const VIZ = new Vec2(200, 150)
  test('directly under the bottom edge, at the frame width, left-aligned with it', () => {
    const plain = frameOf({ body: [{ size: new Vec2(300, 32) }] })
    const layout = frameOf({ body: [{ size: new Vec2(300, 32) }], hostVisualization: VIZ })
    // The frame itself is unchanged by a narrower visualization.
    expect(layout.rect).toEqual(plain.rect)
    expect(layout.returnChip).toEqual(plain.returnChip)
    const viz = layout.hostVisualization!
    expect(viz.top).toBe(layout.rect.bottom)
    expect(viz.left).toBe(layout.rect.left)
    expect(viz.width).toBe(layout.rect.width)
    expect(viz.height).toBe(VIZ.y)
    expect(layout.outline).toEqual(
      new Rect(layout.rect.pos, new Vec2(layout.rect.width, layout.rect.height + VIZ.y)),
    )
    expect(layout.bottom).toBe(viz.bottom)
  })

  test('a visualization wider than the frame widens the frame: both are always as wide', () => {
    const plain = frameOf()
    const wide = new Vec2(plain.rect.width + 250, 150)
    const layout = frameOf({ hostVisualization: wide })
    expect(layout.rect.width).toBe(wide.x)
    expect(layout.hostVisualization!.width).toBe(wide.x)
    // It is content: resizing cannot make the frame narrower than it, and back at it the frame is
    // automatic again.
    expect(layout.contentSize.x).toBe(wide.x)
    expect(
      frameOf({ hostVisualization: wide, userSize: { width: 10, height: 10 } }).rect.width,
    ).toBe(wide.x)
    // The return chip stays at the right end of the frame's bottom edge, above the visualization.
    expect(layout.rect.right - layout.returnChip.right).toBe(FRAME_RETURN_INSET)
    expect(layout.returnChip.bottom).toBe(layout.hostVisualization!.top)
  })

  test("the host's message hangs under the whole box, as under a closed node's visualization", () => {
    const layout = frameOf({ hostVisualization: VIZ, hostMessage: true })
    expect(layout.hostMessageTop).toBe(layout.hostVisualization!.bottom + HOST_MESSAGE_GAP)
    expect(layout.bottom).toBe(layout.hostMessageTop + NODE_MESSAGE_HEIGHT)
  })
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
  // Open, the visualization is the layout's (attached under the frame, in `bottom`): the drawn one
  // is not added again. Closed, it hangs under the node.
  const drawn = { visualizationWidth: 240, visualizationHeight: 150 }
  expect(hostBoxSize({ ...base, ...drawn, messageWidth: undefined })).toEqual(new Vec2(300, 240))
  expect(hostBoxSize({ ...base, ...drawn, frame: undefined, messageWidth: undefined })).toEqual(
    new Vec2(240, 182),
  )
})

describe('a line that grows pushes the placed lines below it, and they return when it shrinks', () => {
  const NODE = new Vec2(160, 32)
  /** A frame with `lines` at their saved places (relative to the content origin). */
  const framed = (...lines: { at: [number, number]; size?: Vec2; [key: string]: unknown }[]) =>
    frameOf({
      body: lines.map(({ at, size, ...rest }) => ({
        position: new Vec2(...at),
        size: size ?? NODE,
        ...rest,
      })),
    })
  /** Where each line is drawn, relative to the content origin. */
  const drawn = (layout: ReturnType<typeof frameOf>) =>
    layout.body.map((pos) => pos.sub(layout.contentOrigin))

  test('the row height is the base height of a node: a bare line pushes nothing', () => {
    expect(BODY_ROW_HEIGHT).toBe(DEFAULT_BODY_NODE_SIZE.y)
    // Even 8px under a line, a line keeps its place while nothing grows.
    expect(drawn(framed({ at: [10, 0] }, { at: [10, 40] }))).toEqual([
      new Vec2(10, 0),
      new Vec2(10, 40),
    ])
  })

  test('a resized line pushes the line below just clear of it, keeping the gap it had', () => {
    const tall = new Vec2(160, 120)
    // 8px below the row: kept 8px below the grown node.
    expect(drawn(framed({ at: [10, 0], size: tall }, { at: [10, 40] }))[1]).toEqual(
      new Vec2(10, 128),
    )
    // Far below: the gap kept is at most BODY_PUSH_GAP, and a line not reached is not moved.
    expect(drawn(framed({ at: [10, 0], size: tall }, { at: [10, 200] }))[1]).toEqual(
      new Vec2(10, 200),
    )
    expect(drawn(framed({ at: [10, 0], size: tall }, { at: [10, 100] }))[1]).toEqual(
      new Vec2(10, 120 + BODY_PUSH_GAP),
    )
    // Shrunk again: drawn at its place.
    expect(drawn(framed({ at: [10, 0] }, { at: [10, 40] }))[1]).toEqual(new Vec2(10, 40))
  })

  test("a line's visualization or message pushes the line below", () => {
    // A visualization is part of the measured size given (`nodeBox`).
    const withVis = new Vec2(200, 32 + 180)
    expect(drawn(framed({ at: [0, 0], size: withVis }, { at: [0, 50] }))[1]).toEqual(
      new Vec2(0, 212 + 18),
    )
    const message = framed({ at: [0, 0], hasMessage: true }, { at: [0, 40] })
    expect(drawn(message)[1]).toEqual(new Vec2(0, 32 + NODE_MESSAGE_GAP + NODE_MESSAGE_HEIGHT + 8))
  })

  test('a line put onto the row of another simply overlaps it, grown or not', () => {
    expect(drawn(framed({ at: [0, 0] }, { at: [20, 10] }))[1]).toEqual(new Vec2(20, 10))
    // Its top is within the row of a line whose visualization is open: still an overlap.
    const withVis = new Vec2(200, 212)
    expect(drawn(framed({ at: [0, 0], size: withVis }, { at: [20, 31] }))[1]).toEqual(
      new Vec2(20, 31),
    )
    // Nor does the lower line push the upper one.
    expect(drawn(framed({ at: [0, 0] }, { at: [20, 10], size: withVis }))[0]).toEqual(
      new Vec2(0, 0),
    )
  })

  test('lines side by side do not push each other', () => {
    const tall = new Vec2(160, 300)
    expect(drawn(framed({ at: [0, 0], size: tall }, { at: [200, 40] }))[1]).toEqual(
      new Vec2(200, 40),
    )
    // A line that grows wider reaches the line below its new width.
    const wide = new Vec2(400, 100)
    expect(drawn(framed({ at: [0, 0], size: wide }, { at: [200, 40] }))[1]).toEqual(
      new Vec2(200, 108),
    )
  })

  test('a pushed line pushes the line below it in turn', () => {
    const tall = new Vec2(160, 100)
    const layout = framed({ at: [0, 0], size: tall }, { at: [0, 40] }, { at: [0, 80] })
    expect(drawn(layout)).toEqual([new Vec2(0, 0), new Vec2(0, 108), new Vec2(0, 148)])
    // Whatever the code order.
    const reversed = framed({ at: [0, 80] }, { at: [0, 40] }, { at: [0, 0], size: tall })
    expect(drawn(reversed)).toEqual([new Vec2(0, 148), new Vec2(0, 108), new Vec2(0, 0)])
  })

  test('a dragged line neither pushes nor is pushed', () => {
    const tall = new Vec2(160, 100)
    expect(drawn(framed({ at: [0, 0], size: tall, dragged: true }, { at: [0, 40] }))[1]).toEqual(
      new Vec2(0, 40),
    )
    expect(drawn(framed({ at: [0, 0], size: tall }, { at: [0, 40], dragged: true }))[1]).toEqual(
      new Vec2(0, 40),
    )
  })

  test('the frame fits the lines as drawn, and the stack starts below them', () => {
    const tall = new Vec2(160, 100)
    const before = framed({ at: [0, 0] }, { at: [0, 40] })
    const after = framed({ at: [0, 0], size: tall }, { at: [0, 40] })
    // The lower line is drawn 68px lower: the frame is that much taller.
    expect(after.contentSize.y - before.contentSize.y).toBe(68)
    expect(after.returnChip.top).toBeGreaterThan(after.body[1]!.y + 32)
    const stacked = frameOf({
      body: [
        { position: new Vec2(0, 0), size: tall },
        { position: new Vec2(0, 40), size: NODE },
        { size: NODE },
      ],
    })
    expect(stacked.body[2]!.y).toBeGreaterThan(stacked.body[1]!.y + 32)
  })

  test('lines with no saved place are stacked as ever', () => {
    const tall = new Vec2(160, 100)
    const layout = frameOf({ body: [{ size: tall }, { size: NODE }] })
    expect(layout.body[1]!.y - layout.body[0]!.y).toBe(100 + 40)
  })
})

test('the lowest line’s “add component” button is inside the frame, above the bottom row', () => {
  // The button hangs below its node: its bottom is 75 px under the node's (see
  // `CreateNodeFromPortButton.vue`). Wherever the lowest line is, stacked or placed, the frame
  // reaches past the button, and the bottom row (`return`, the call picker) starts below it.
  const BUTTON_BOTTOM = 75
  for (const position of [undefined, new Vec2(300, 220)]) {
    const layout = frameOf({ body: [{ size: new Vec2(160, 32), position }] })
    const buttonBottom = layout.body[0]!.y + 32 + BUTTON_BOTTOM
    expect(buttonBottom).toBeLessThan(layout.returnChip.top)
    expect(buttonBottom).toBeLessThan(layout.controlsTop)
    expect(layout.returnChip.bottom).toBe(layout.rect.bottom)
  }
})

describe('room for the lanes of the edges into a body node’s rows', () => {
  const at = (x: number, y: number, extra = {}) => ({
    size: new Vec2(150, 120),
    bareSize: new Vec2(150, BODY_ROW_HEIGHT),
    position: new Vec2(x, y),
    ...extra,
  })
  const drawnX = (layout: ReturnType<typeof frameOf>) =>
    layout.body.map(({ x }) => x - layout.contentOrigin.x)

  test('a node too close to the frame’s edge is drawn further right by what is missing', () => {
    const layout = frameOf({ body: [at(2, 40, { laneWidth: 26 }), at(2, 300), at(80, 500)] })
    expect(drawnX(layout)).toEqual([26, 2, 80])
    // Its own place is as saved: without lanes it is drawn there again.
    expect(layout.places[0]).toEqual(new Vec2(2, 40))
    expect(drawnX(frameOf({ body: [at(2, 40), at(2, 300), at(80, 500)] }))).toEqual([2, 2, 80])
  })

  test('the nodes beside it stay clear of it, each other too, and keep their saved places', () => {
    const tall = new Vec2(160, 120)
    const row = [
      at(2, 60, { laneWidth: 26, size: tall }),
      at(170, 60),
      at(340, 80),
      // Not in the way: further right, or in another row.
      at(700, 60),
      at(170, 400),
    ]
    const layout = frameOf({ body: row })
    expect(drawnX(layout)).toEqual([26, 194, 364, 700, 170])
    expect(layout.body.map(({ y }) => y)).toEqual(
      frameOf({ body: [...row] }).body.map(({ y }) => y),
    )
    expect(layout.places.map(({ x }) => x)).toEqual([2, 170, 340, 700, 170])
    const without = frameOf({ body: row.map((node) => ({ ...node, laneWidth: 0 })) })
    expect(drawnX(without)).toEqual([2, 170, 340, 700, 170])
    expect(layout.body.map(({ y }) => y)).toEqual(without.body.map(({ y }) => y))
  })

  test('a node with room for its lanes is not moved', () => {
    expect(drawnX(frameOf({ body: [at(80, 40, { laneWidth: 68 })] }))).toEqual([80])
  })

  test('the frame is wide enough for the node where it is drawn', () => {
    const wide = { size: new Vec2(700, 120), position: new Vec2(2, 40) }
    const without = frameOf({ body: [wide] }).rect.width
    expect(frameOf({ body: [{ ...wide, laneWidth: 68 }] }).rect.width).toBe(without + 66)
  })

  test('a node being dragged is drawn under the pointer', () => {
    expect(drawnX(frameOf({ body: [at(2, 40, { laneWidth: 26, dragged: true })] }))).toEqual([2])
  })
})
