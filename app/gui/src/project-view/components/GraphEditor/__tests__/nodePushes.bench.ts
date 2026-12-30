import {
  opened,
  randomColumns,
  randomContent,
  seededRandom,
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
})
