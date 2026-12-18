/**
 * @file The first write to a frame no one has edited saves the places of its unplaced lines where
 * they are when nothing has grown: a line pushed by another's visualization or message is saved at
 * its place in the stack, is drawn where it was, and comes back when the growth ends.
 */
import { setupFrameStore } from '$/providers/openedProjects/graph/__tests__/frameStoreHarness'
import { assert } from '@/util/assert'
import { Vec2 } from '@/util/data/vec2'
import { expect, test } from 'vitest'
import { nextTick } from 'vue'
import { SourceRange } from 'ydoc-shared/util/data/text'

const CODE = `main =
    prices = [12.5, 8, 20]
    result = prices.map item->
        first = item * 2
        second = first + 1
        second.round
    result
`

function rangeOf(text: string): SourceRange {
  const from = CODE.indexOf(text)
  assert(from >= 0)
  return SourceRange.unsafeFromBounds(from, from + text.length)
}

const spans = {
  host: rangeOf(`prices.map item->
        first = item * 2
        second = first + 1
        second.round`),
  first: rangeOf('item * 2'),
  second: rangeOf('first + 1'),
  third: rangeOf('second.round'),
} satisfies Record<string, SourceRange>

const LINES = ['first', 'second', 'third'] as const
type Line = (typeof LINES)[number]
const NODE = new Vec2(160, 32)
const VIS_HEIGHT = 150

type Growth = 'visualization' | 'message'

/**
 * A live store with the frame open and measured. With `places`, the lines have those saved places
 * (an edited frame); without, the frame is one no one has edited.
 */
async function setup(places?: readonly Vec2[]) {
  const ctx = setupFrameStore(
    CODE,
    spans,
    'host',
    { open: true, call: 1 },
    (mod, id) => {
      mod.get(id('host')).mutableNodeMetadata().set('position', { x: 100, y: 50 })
      LINES.forEach((line, index) => {
        const place = places?.[index]
        if (place)
          mod
            .get(id(line))
            .mutableNodeMetadata()
            .set('position', { ...place.xy(), inFrame: true })
      })
    },
    true,
  )
  for (const name of ['host', ...LINES] as const)
    ctx.store.nodeBareSizes.set(ctx.nodeId(name), NODE)
  await nextTick()
  /** Every line's saved position, copied. */
  const saved = () =>
    LINES.map((name) => {
      const position = ctx.mod
        .get(ctx.store.db.idFromExternal(ctx.nodeId(name))!)
        .nodeMetadata.get('position')
      return position && { ...position }
    })
  const layout = () => ctx.store.openFrames.get(ctx.nodeId('host'))!.layout
  /** Each line's place in the frame, as drawn. */
  const drawn = () =>
    LINES.map((name) =>
      ctx.store.db.nodeIdToNode.get(ctx.nodeId(name))!.position.sub(layout().contentOrigin),
    )
  /** `first` grows: its visualization opens, or a message appears under it. */
  async function grow(growth: Growth, on: boolean) {
    if (growth === 'visualization')
      ctx.store.setNodeVisualization(
        ctx.nodeId('first'),
        on ? { visible: true, height: VIS_HEIGHT } : { visible: false },
      )
    else if (on) ctx.store.nodeHasMessage.add(ctx.nodeId('first'))
    else ctx.store.nodeHasMessage.delete(ctx.nodeId('first'))
    await nextTick()
  }
  return { ...ctx, saved, layout, drawn, grow }
}

type Ctx = Awaited<ReturnType<typeof setup>>

/** The places of a frame no one has edited, with nothing grown: the stack. */
async function stackPlaces() {
  return (await setup()).drawn()
}

const asSaved = (places: readonly Vec2[]) =>
  places.map((place) => ({ ...place.xy(), inFrame: true }))

/** Drag `name` from where it is drawn by `offset`, as `useNodesDragging` does, and drop it. */
async function dragBy(ctx: Ctx, name: Line, offset: Vec2) {
  const { store, module, nodeId } = ctx
  const id = nodeId(name)
  const start = store.db.nodeIdToNode.get(id)!.position
  store.startNodesDrag([id])
  module.batchEdits(() => store.dragNodePositions([[id, start]]))
  await nextTick()
  module.batchEdits(() => store.dragNodePositions([[id, start.add(offset)]]))
  await nextTick()
  const beforeDrop = ctx.drawn()
  store.endNodesDrag([[id, start.add(offset)]])
  await nextTick()
  return { start: start.sub(ctx.layout().contentOrigin), beforeDrop }
}

const GROWTHS: Growth[] = ['visualization', 'message']

test.each(GROWTHS)(
  "the untouched stack under a line's %s is drawn as the make-room pass draws its places",
  async (growth) => {
    const stack = await stackPlaces()
    const untouched = await setup()
    await untouched.grow(growth, true)
    const edited = await setup(stack)
    await edited.grow(growth, true)
    expect(untouched.drawn()[1]!.y).toBeGreaterThan(stack[1]!.y)
    expect(untouched.drawn()).toEqual(edited.drawn())
    expect(untouched.layout().rect).toEqual(edited.layout().rect)
  },
)

test.each(GROWTHS)(
  'dropping the upper line while its %s pushes the lines below saves their places in the stack; they come back when it ends',
  async (growth) => {
    const stack = await stackPlaces()
    const ctx = await setup()
    await ctx.grow(growth, true)
    const before = ctx.drawn()
    const offset = new Vec2(30, 0)
    await dragBy(ctx, 'first', offset)
    expect(ctx.saved()).toEqual(asSaved([before[0]!.add(offset), stack[1]!, stack[2]!]))
    // Nothing but the dragged line has moved: the lines below are pushed as before.
    expect(ctx.drawn()).toEqual([before[0]!.add(offset), before[1], before[2]])
    // The growth ends: the lines below are drawn at their places, with no gap.
    await ctx.grow(growth, false)
    expect(ctx.drawn()).toEqual([before[0]!.add(offset), stack[1], stack[2]])
  },
)

test.each(GROWTHS)(
  'a drag in an untouched frame under a %s draws every line as in a frame with the stack saved',
  async (growth) => {
    const stack = await stackPlaces()
    for (const name of LINES) {
      const offset = new Vec2(25, 12)
      const untouched = await setup()
      await untouched.grow(growth, true)
      const edited = await setup(stack)
      await edited.grow(growth, true)
      expect(untouched.drawn()).toEqual(edited.drawn())
      const a = await dragBy(untouched, name, offset)
      const b = await dragBy(edited, name, offset)
      // During the drag (the drafts are the places the drop saves) and after the drop alike.
      expect(a.beforeDrop).toEqual(b.beforeDrop)
      expect(untouched.drawn()).toEqual(edited.drawn())
      expect(untouched.saved()).toEqual(edited.saved())
      await untouched.grow(growth, false)
      await edited.grow(growth, false)
      expect(untouched.drawn()).toEqual(edited.drawn())
    }
  },
)

test.each(GROWTHS)(
  'dropping a line pushed by a %s saves it where dropped and the others at their places in the stack',
  async (growth) => {
    const stack = await stackPlaces()
    const ctx = await setup()
    await ctx.grow(growth, true)
    const offset = new Vec2(200, 10)
    const { start, beforeDrop } = await dragBy(ctx, 'second', offset)
    expect(start.y).toBeGreaterThan(stack[1]!.y)
    expect(ctx.saved()).toEqual(asSaved([stack[0]!, start.add(offset), stack[2]!]))
    // The drop moves nothing: the drafts were the places saved.
    expect(ctx.drawn()).toEqual(beforeDrop)
    await ctx.grow(growth, false)
    expect(ctx.drawn()).toEqual([stack[0], start.add(offset), stack[2]])
  },
)

const WRITES = {
  colour: (ctx: Ctx, name: Line) => ctx.store.overrideNodeColor(ctx.nodeId(name), '#ff0000'),
  'display mode': (ctx: Ctx, name: Line) =>
    ctx.store.setNodeDisplayMode(ctx.nodeId(name), 'expanded'),
  height: (ctx: Ctx, name: Line) => ctx.store.setNodeHeight(ctx.nodeId(name), 80),
} satisfies Record<string, (ctx: Ctx, name: Line) => void>

test.each(
  GROWTHS.flatMap((growth) =>
    Object.keys(WRITES).flatMap((write) =>
      LINES.map((line) => ({ growth, write: write as keyof typeof WRITES, line })),
    ),
  ),
)(
  'the first $write of $line under a $growth saves the places of the stack, moving nothing',
  async ({ growth, write, line }) => {
    const stack = await stackPlaces()
    const ctx = await setup()
    await ctx.grow(growth, true)
    const before = ctx.drawn()
    WRITES[write](ctx, line)
    await nextTick()
    expect(ctx.saved().map((place) => place && { x: place.x, y: place.y, inFrame: true })).toEqual(
      asSaved(stack),
    )
    expect(ctx.drawn()).toEqual(before)
    await ctx.grow(growth, false)
    expect(ctx.drawn()).toEqual(stack)
  },
)
