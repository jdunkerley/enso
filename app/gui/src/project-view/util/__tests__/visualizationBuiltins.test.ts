/** @file What a run-time compiled visualization gets from the IDE (`import … from 'builtins'`). */
import * as builtins from '@/util/visualizationBuiltins'
import { expect, test } from 'vitest'

test('a visualization can load the map library that comes with the IDE', () => {
  expect(builtins.loadMapLibre).toBeTypeOf('function')
})
