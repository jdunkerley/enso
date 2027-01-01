import { ensoMarkdown } from '@/components/MarkdownEditor/codemirror'
import {
  exampleBlocks,
  exampleDecoratorExt,
} from '@/components/MarkdownEditor/codemirror/decoration/examples'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { expect, test } from 'vitest'

const DOC = [
  'Intro.',
  '```',
  'not = an example',
  '```',
  '## Examples',
  '### One',
  '```',
  'x = 1',
  '```',
  'Returns an Integer',
  '',
  '    1',
  '## Remarks',
  '```',
  'also = not an example',
  '```',
].join('\n')

const markdown = () =>
  ensoMarkdown({ customClipboardAction: () => false, customDropAction: () => false })

const viewOf = (doc: string, copied: string[] = []) =>
  new EditorView({
    state: EditorState.create({
      doc,
      extensions: [markdown(), exampleDecoratorExt((c) => copied.push(c))],
    }),
  })

const linesOf = (view: EditorView, selector: string) =>
  [...view.dom.querySelectorAll(selector)].map((line) => line.textContent)

test('only fenced blocks under ## Examples are examples', () => {
  const state = EditorState.create({ doc: DOC, extensions: [markdown()] })
  expect(exampleBlocks(state).map((b) => b.code)).toEqual(['x = 1'])
})

test('a Copy button per example, which copies the code and not what it returns', () => {
  const copied: string[] = []
  const view = viewOf(DOC, copied)
  const buttons = view.dom.querySelectorAll('.cm-exampleCopy')
  expect(buttons).toHaveLength(1)
  ;(buttons[0] as HTMLButtonElement).click()
  expect(copied).toEqual(['x = 1'])
  view.destroy()
})

test('the "Returns" line and the value under it are styled, without the indentation', () => {
  const view = viewOf(DOC)
  expect(linesOf(view, '.cm-exampleReturns')).toEqual(['Returns an Integer'])
  expect(linesOf(view, '.cm-exampleResult')).toEqual(['1'])
  view.destroy()
})

const MIXED = [
  '## Examples',
  '```',
  'a = 1',
  '```',
  'A note, not a result.',
  '',
  '    1',
  '',
  '```',
  'x = = 1',
  '```',
  'Returns a Vector',
  '',
  '    [1,',
  '     2]',
  '',
  '```enso',
  'IO.println 2',
  '```',
  'Prints 2.',
].join('\n')

test('an example that does not parse gets no Copy button but keeps its result style', () => {
  const copied: string[] = []
  const view = viewOf(MIXED, copied)
  const buttons = view.dom.querySelectorAll('.cm-exampleCopy')
  expect(buttons).toHaveLength(2)
  for (const b of buttons) (b as HTMLButtonElement).click()
  expect(copied).toEqual(['a = 1', 'IO.println 2'])
  expect(linesOf(view, '.cm-exampleReturns')).toEqual(['Returns a Vector', 'Prints 2.'])
  expect(linesOf(view, '.cm-exampleResult')).toEqual(['[1,', ' 2]'])
  view.destroy()
})
