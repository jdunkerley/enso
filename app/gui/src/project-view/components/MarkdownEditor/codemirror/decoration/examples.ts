import { exampleToNodes } from '@/components/ComponentHelp/examples'
import { syntaxTree } from '@codemirror/language'
import {
  type EditorState,
  type Extension,
  type Range,
  StateEffect,
  StateField,
} from '@codemirror/state'
import { Decoration, type DecorationSet, EditorView, WidgetType } from '@codemirror/view'

/** The fenced code blocks under a `## Examples` heading (until the next `##`): where each starts and ends, and its code. */
export function exampleBlocks(state: EditorState): { from: number; to: number; code: string }[] {
  const blocks: { from: number; to: number; code: string }[] = []
  let inExamples = false
  for (let node = syntaxTree(state).topNode.firstChild; node; node = node.nextSibling) {
    if (node.name === 'ATXHeading2') {
      inExamples = /^##\s*Examples\s*$/.test(state.sliceDoc(node.from, node.to))
    } else if (inExamples && node.name === 'FencedCode') {
      const text = node.getChild('CodeText')
      if (text)
        blocks.push({ from: node.from, to: node.to, code: state.sliceDoc(text.from, text.to) })
    }
  }
  return blocks
}

class CopyWidget extends WidgetType {
  constructor(
    readonly code: string,
    readonly onCopy: (code: string) => void,
  ) {
    super()
  }
  override eq(other: CopyWidget) {
    return other.code === this.code
  }
  override toDOM() {
    const button = document.createElement('button')
    button.className = 'cm-exampleCopy'
    button.type = 'button'
    button.textContent = 'Copy'
    button.title = 'Copy as nodes, to paste into the graph'
    button.addEventListener('mousedown', (e) => e.preventDefault()) // keep the editor's selection
    button.addEventListener('click', () => {
      this.onCopy(this.code)
      button.textContent = 'Copied'
      setTimeout(() => (button.textContent = 'Copy'), 1500)
    })
    return button
  }
  override ignoreEvent() {
    return true
  }
}

/** Which examples can be copied has changed: what `canCopy` of {@link exampleDecoratorExt} reads has. */
export const copyableExamplesChanged = StateEffect.define<null>()

/** What an example says it gives: the line after its code, and the value indented under that. */
const STATES_RESULT = /^(Returns|Prints|Writes) /

function resultDecorations(state: EditorState): Range<Decoration>[] {
  const ranges: Range<Decoration>[] = []
  const lines = (from: number, to: number) => {
    const first = state.doc.lineAt(from).number
    const last = state.doc.lineAt(to).number
    return Array.from({ length: last - first + 1 }, (_, i) => state.doc.line(first + i))
  }
  let inExamples = false
  for (let node = syntaxTree(state).topNode.firstChild; node; node = node.nextSibling) {
    if (node.name === 'ATXHeading2') {
      inExamples = /^##\s*Examples\s*$/.test(state.sliceDoc(node.from, node.to))
      continue
    }
    if (!inExamples || node.name !== 'FencedCode') continue
    const says = node.nextSibling
    if (says?.name !== 'Paragraph' || !STATES_RESULT.test(state.sliceDoc(says.from, says.to)))
      continue
    for (const line of lines(says.from, says.to))
      ranges.push(Decoration.line({ class: 'cm-exampleReturns' }).range(line.from))
    const value = says.nextSibling
    if (value?.name !== 'CodeBlock') continue
    const valueLines = lines(value.from, value.to)
    // The indentation that makes it a block is markup: the value's own starts after it.
    const indent = Math.min(
      ...valueLines.filter((line) => line.text.trim()).map((line) => line.text.search(/\S/)),
    )
    valueLines.forEach((line, i) => {
      const classes = [
        'cm-exampleResult',
        ...(i === 0 ? ['cm-exampleResult-first'] : []),
        ...(i === valueLines.length - 1 ? ['cm-exampleResult-last'] : []),
      ]
      ranges.push(Decoration.line({ class: classes.join(' ') }).range(line.from))
      const hidden = Math.min(indent, line.length)
      if (hidden > 0) ranges.push(Decoration.replace({}).range(line.from, line.from + hidden))
    })
  }
  return ranges
}

function decorations(
  state: EditorState,
  onCopy: (code: string) => void,
  canCopy: (code: string) => boolean,
): DecorationSet {
  const ranges: Range<Decoration>[] = resultDecorations(state)
  for (const block of exampleBlocks(state)) {
    if (canCopy(block.code)) {
      ranges.push(
        Decoration.widget({ widget: new CopyWidget(block.code, onCopy), side: 1 }).range(
          block.from,
        ),
      )
    }
  }
  return Decoration.set(ranges, true)
}

/**
 * Copy buttons on the examples that `canCopy` (by default, those that are nodes), and the look of
 * what each says it returns.
 */
export function exampleDecoratorExt(
  onCopy: (code: string) => void,
  canCopy: (code: string) => boolean = (code) => exampleToNodes(code) != null,
): Extension {
  return StateField.define<DecorationSet>({
    create: (state) => decorations(state, onCopy, canCopy),
    update: (prev, tr) =>
      (
        tr.docChanged ||
        syntaxTree(tr.state) !== syntaxTree(tr.startState) ||
        tr.effects.some((effect) => effect.is(copyableExamplesChanged))
      ) ?
        decorations(tr.state, onCopy, canCopy)
      : prev,
    provide: (f) => EditorView.decorations.from(f),
  })
}
