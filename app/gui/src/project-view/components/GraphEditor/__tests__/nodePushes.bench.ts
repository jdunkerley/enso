import {
  opened,
  randomColumns,
  randomContent,
  seededRandom,
  tall,
} from '@/components/GraphEditor/__tests__/randomColumns'
import { derivePushes } from '@/components/GraphEditor/nodePushes'
import { bench, describe } from 'vitest'

/** The budget is 5 ms with 10 open. */
describe('derivePushes, 500 nodes', () => {
  for (const open of [1, 10, 100, 500]) {
    const random = seededRandom(open)
    const nodes = randomColumns(random, 500).map((node, i) =>
      i % (500 / open) === 0 ? opened(node, randomContent(random)) : node,
    )
    bench(`${open} open`, () => {
      derivePushes(nodes)
    })
  }
  // The worst case: in columns 70 px apart, each tall node covers the next ones, and they those below.
  for (const count of [10, 100]) {
    const nodes = randomColumns(seededRandom(count), 500).map((node, i) =>
      i % (500 / count) === 0 ? tall(node) : node,
    )
    bench(`${count} tall, each over the nodes below it`, () => {
      derivePushes(nodes)
    })
  }
})
