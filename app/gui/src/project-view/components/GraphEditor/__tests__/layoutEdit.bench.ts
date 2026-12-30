import {
  opened,
  randomColumns,
  randomContent,
  seededRandom,
} from '@/components/GraphEditor/__tests__/randomColumns'
import { layoutEdit } from '@/components/GraphEditor/layoutEdit'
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
