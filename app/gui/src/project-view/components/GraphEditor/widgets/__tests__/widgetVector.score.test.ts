/** @file Which lists the list widget takes while the widget of their argument is still asked for. */
import type { GraphDb } from '$/providers/openedProjects/graph/graphDatabase'
import { Score, WidgetInput } from '$/providers/openedProjects/widgetRegistry'
import { pending } from '$/providers/openedProjects/widgetRegistry/configuration'
import { widgetDefinition } from '@/components/GraphEditor/widgets/WidgetVector.vue'
import { Ast } from '@/util/ast'
import { expect, test } from 'vitest'

test.each`
  items    | score
  ${3}     | ${Score.Mismatch}
  ${16}    | ${Score.Mismatch}
  ${17}    | ${Score.Good}
  ${5_000} | ${Score.Good}
`('a list of $items: the plain widgets would draw every item of a long one', ({ items, score }) => {
  const code = `[${Array.from({ length: items }, (_, i) => i).join(', ')}]`
  const input: WidgetInput = {
    ...WidgetInput.FromAst(Ast.parseExpression(code)!),
    dynamicConfig: pending(),
  }
  const props = { input, nesting: 0 } as Parameters<typeof widgetDefinition.score>[0]
  expect(widgetDefinition.score(props, {} as GraphDb)).toBe(score)
})
