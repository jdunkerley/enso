import {
  opened,
  randomColumns,
  randomContent,
  seededRandom,
  tall,
} from '@/components/GraphEditor/__tests__/randomColumns'
import { layoutEdit, type PlacedNode } from '@/components/GraphEditor/layoutEdit'
import { derivePushes } from '@/components/GraphEditor/nodePushes'
import { bench, describe } from 'vitest'

/** The budget is 10 ms with 10 open. */
describe('layoutEdit, a small move of one of 500 nodes', () => {
  for (const open of [1, 10, 100]) {
    const random = seededRandom(open)
    const nodes = randomColumns(random, 500).map((node, i) =>
      i % (500 / open) === 0 ? opened(node, randomContent(random)) : node,
    )
    const { places } = derivePushes(nodes)
    // A different node each time: how many others it carries along differs much.
    let turn = 0
    bench(`${open} open`, () => {
      const id = `${(turn++ * 37) % nodes.length}`
      const { x, y } = places.get(id)!
      layoutEdit(nodes, nodes, new Map([[id, { x: x + 20, y: y + 20 }]]))
    })
  }
})

describe('layoutEdit, a small move of one of 500 nodes, 10 open and 100 tall', () => {
  const random = seededRandom(10)
  const nodes = randomColumns(random, 500).map((node, i) =>
    i % 50 === 0 ? opened(node, randomContent(random))
    : i % 5 === 1 ? tall(node)
    : node,
  )
  const { places } = derivePushes(nodes)
  let turn = 0
  bench('10 open, 100 tall', () => {
    const id = `${(turn++ * 37) % nodes.length}`
    const { x, y } = places.get(id)!
    layoutEdit(nodes, nodes, new Map([[id, { x: x + 20, y: y + 20 }]]))
  })
})

/** As after a long session: `moves` small moves have settled many nodes, which could all go back. */
describe('layoutEdit, a small move of one of 500 nodes, many of them settled', () => {
  for (const [open, moves] of [
    [10, 20],
    [10, 60],
    [100, 60],
  ] as const) {
    const random = seededRandom(open)
    let nodes: PlacedNode[] = randomColumns(random, 500).map((node, i) =>
      i % (500 / open) === 0 ? opened(node, randomContent(random)) : node,
    )
    let turn = 0
    const move = () => {
      const id = `${(turn++ * 37) % nodes.length}`
      const { x, y } = derivePushes(nodes).places.get(id)!
      return layoutEdit(nodes, nodes, new Map([[id, { x: x + 20, y: y + 20 }]]))
    }
    while (turn < moves) {
      const changes = move()
      nodes = nodes.map((node) => ({ ...node, ...changes.get(node.id) }))
    }
    const settled = nodes.filter((node) => node.earlier).length
    bench(`${open} open, ${settled} settled`, () => void move())
  }
})
