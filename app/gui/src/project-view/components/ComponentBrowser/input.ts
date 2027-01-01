import { useCurrentProject } from '$/components/WithCurrentProject.vue'
import type { NodeId } from '$/providers/openedProjects/graph'
import type { GraphDb, NodeBlock } from '$/providers/openedProjects/graph/graphDatabase'
import {
  requiredImportEquals,
  requiredImports,
  staticEntryCode,
  type RequiredImport,
} from '$/providers/openedProjects/module/imports'
import type { SuggestionDb } from '$/providers/openedProjects/suggestionDatabase'
import {
  entryDisplayOwner,
  entryHasOwner,
  entryIsStatic,
  type SuggestionEntry,
  type SuggestionId,
} from '$/providers/openedProjects/suggestionDatabase/entry'
import { proxyRefs, type ToValue } from '$/utils/reactivity'
import type { Filter, SelfArg } from '@/components/ComponentBrowser/filtering'
import type { CarriedComponentBrowserInput } from '@/components/GraphEditor/viewCarryOver'
import { Ast } from '@/util/ast'
import { selfArgSeparator } from '@/util/ast/abstract'
import { ANY_TYPE } from '@/util/ensoTypes'
import type { ProjectPath } from '@/util/projectPath'
import { qnLastSegment } from '@/util/qualifiedName'
import { createGlobalState } from '@vueuse/core'
import { Err, Ok, type Result } from 'enso-common/src/utilities/data/result'
import {
  computed,
  readonly,
  ref,
  shallowRef,
  toRef,
  toValue,
  type ComputedRef,
  type Ref,
} from 'vue'
import { Range } from 'ydoc-shared/util/data/range'

/** Information how the component browser is used, needed for proper input initializing. */
export type Usage =
  | {
      type: 'newNode'
      sourcePort?: Ast.AstId | undefined
      /**
       * The name `sourcePort`'s value will be given when the node is created, when it has none yet
       * (the line a function frame returns): the new node's code is written with it.
       */
      sourceName?: Ast.Identifier | undefined
      /** The block the node will be written in (the method's when not given): what is in scope. */
      block?: NodeBlock | undefined
    }
  | { type: 'editNode'; node: NodeId; cursorPos: number }

/**
 * The current effective interpretation of the component browser's input, derived from the
 * selected mode and the user-typed text. The `mode` tag identifies which of the three
 * operating modes the CB is in; the remaining fields carry mode-specific data the
 * surrounding view needs to render the panel. Computed, not stored — the underlying state
 * is `selectedMode` plus the text/selection model.
 *
 * See https://github.com/enso-org/enso/issues/10598 for design details.
 */
export type ComponentBrowserInterpretation =
  | {
      mode: 'componentBrowsing'
      filter: Filter
      literal?: Ast.TextLiteral | Ast.NumericLiteral | Ast.NegationApp | undefined
    }
  | {
      mode: 'codeEditing'
      code: string
      appliedSuggestion?: SuggestionEntry
    }

/**
 * The user-selectable mode tag — the `mode` discriminator of {@link ComponentBrowserInterpretation}:
 * - `componentBrowsing` when the user is searching the suggestion list to add a new component,
 * - `codeEditing` for free-form code editing on a new or existing node.
 */
export type ComponentBrowserMode = ComponentBrowserInterpretation['mode']

/**
 * The mode the user last picked by hand, shared by every Component Browser in the window and
 * `undefined` until they pick one. Deliberately not persisted: a fresh app start opens in
 * component browsing rather than in whatever the last session ended on.
 */
const useLastPickedMode = createGlobalState(() => ref<ComponentBrowserMode>())

/** Component Browser Input Data */
export function useComponentBrowserInput(
  graphDb: ToValue<GraphDb> = toRef(useCurrentProject().graph.value, 'db'),
  suggestionDb: ToValue<SuggestionDb> = toRef(useCurrentProject().suggestionDb.value, 'entries'),
  lastPickedMode: Ref<ComponentBrowserMode | undefined> = useLastPickedMode(),
) {
  const text = ref('')
  const cbUsage = ref<Usage>()
  const selection = ref(Range.empty)
  const imports = shallowRef<RequiredImport[]>([])
  /**
   * Imports of the libraries whose macros were applied, with the macro's code. They name no
   * identifier of the text (`..Workbook` does not name `Excel_Format`), so they are kept while the
   * code still holds the macro, not while it names the imported identifier.
   */
  const macroImports = shallowRef<{ code: string; imports: RequiredImport[] }[]>([])
  const sourceNodeIdentifier = ref<Ast.Identifier>()
  /** The block the edited code is (or will be) in: names are looked up as its lines read them. */
  const block = computed<NodeBlock | undefined>(() => {
    const usage = cbUsage.value
    if (usage?.type === 'newNode') return usage.block
    return usage?.type === 'editNode' ? toValue(graphDb).blockOf(usage.node) : undefined
  })
  /**
   * The node being edited, when one is: a name its code reads means what it means there (a later
   * line of a function frame may bind the same name).
   */
  const editedNode = computed<NodeId | undefined>(() => {
    const usage = cbUsage.value
    return usage?.type === 'editNode' ? usage.node : undefined
  })
  /**
   * The suggestion the user just accepted, if any. Surfaced through {@link interpretation} so the
   * editor can show the suggestion's icon while the user is fine-tuning its arguments.
   * Cleared on `reset`, on `setSelectedMode` away from `codeEditing`, and on
   * `switchToCodeEditMode` (which only carries text, no suggestion).
   */
  const appliedSuggestion = ref<SuggestionEntry>()
  const selectedMode = ref<ComponentBrowserMode>('componentBrowsing')
  /**
   * `true` when the CB was opened on an existing node — the mode is determined by the node
   * type and cannot be changed by the user. Derived from `cbUsage`, not separately tracked.
   */
  const modeLocked = computed(() => cbUsage.value?.type === 'editNode')

  // Text Model to being edited externally (by user).
  //
  // Some user actions (like typing operator right after input) may handled differently than
  // internal changes (like applying suggestion).
  const contentModel = computed({
    get: () => ({
      text: text.value,
      selection: selection.value,
    }),
    set: ({ text: newText, selection: newSelection }) => {
      if (newSelection) {
        selection.value = newSelection
      }
      if (newText !== text.value) {
        const parsed = extractSourceNode(newText)
        // Auto-extract `<source>.<rest>` into the source-port slot when the user is composing
        // a brand-new node in code-editing mode and hasn't anchored a source yet. Skipped when
        // editing an existing node — the user already settled on that node's code shape and
        // shouldn't have it silently chopped up under their cursor.
        if (
          cbUsage.value?.type === 'newNode' &&
          selectedMode.value === 'codeEditing' &&
          !sourceNodeIdentifier.value &&
          parsed.sourceNodeIdentifier
        ) {
          alterInput(parsed.text, -(parsed.sourceNodeIdentifier.length + 1))
          sourceNodeIdentifier.value = parsed.sourceNodeIdentifier
        } else {
          text.value = newText
        }
      }
    },
  })

  function alterInput(newText: string, prefixLengthChange: number) {
    text.value = newText
    selection.value = selection.value
      .shift(prefixLengthChange)
      .clip(Range.fromStartAndLength(0, newText.length))
  }

  const interpretation: ComputedRef<ComponentBrowserInterpretation> = computed(() => {
    if (selectedMode.value === 'codeEditing') {
      return {
        mode: 'codeEditing',
        code: applySourceNode(text.value),
        ...(appliedSuggestion.value ? { appliedSuggestion: appliedSuggestion.value } : {}),
      }
    }
    let literal: Ast.MutableTextLiteral | Ast.NumericLiteral | Ast.NegationApp | undefined =
      Ast.TextLiteral.tryParse(text.value)
    if (literal == null) {
      literal = Ast.NumericLiteral.tryParseWithSign(text.value)
    } else {
      literal.fixBoundaries()
    }
    return {
      mode: 'componentBrowsing',
      filter: {
        pattern: text.value,
        ...(sourceNodeType.value != null ? { selfArg: sourceNodeType.value } : {}),
      },
      literal,
    }
  })

  const sourceNodeType = computed<SelfArg | null>(() => {
    if (!sourceNodeIdentifier.value) return null
    const graphDbValue = toValue(graphDb)
    const usage = cbUsage.value
    // A source that has no name yet is known by its port: its name binds nothing so far.
    const unnamedSource =
      (
        usage?.type === 'newNode' &&
        usage.sourcePort != null &&
        usage.sourceName === sourceNodeIdentifier.value
      ) ?
        usage.sourcePort
      : undefined
    if (
      unnamedSource == null &&
      graphDbValue.resolveIdentifier(sourceNodeIdentifier.value, block.value, editedNode.value) ==
        null
    )
      return null
    const typeInfo =
      unnamedSource != null ?
        graphDbValue.getExpressionInfo(unnamedSource)?.typeInfo
      : graphDbValue.getTypeOfIdentifier(sourceNodeIdentifier.value, block.value, editedNode.value)
    if (typeInfo == null) return { type: 'unknown' }
    const ancestors = [...typeInfo.ancestors(toValue(suggestionDb))]
    return { type: 'known', typeInfo, ancestors }
  })

  /** Apply given suggested entry to the input. */
  function applySuggestion(
    id: SuggestionId,
    suffix: string | undefined,
    contributor?: SuggestionId,
  ): Result {
    const suggestionDbValue = toValue(suggestionDb)
    const entry = suggestionDbValue.get(id)
    if (!entry) return Err(`No entry with id ${id}`)
    appliedSuggestion.value = entry
    selectedMode.value = 'codeEditing'
    const { newText, requiredImport } = inputAfterApplyingSuggestion(entry)
    const newTextWithSuffix = suffix ? `${newText}${suffix}` : newText
    text.value = newTextWithSuffix
    selection.value = Range.emptyAt(newTextWithSuffix.length)
    if (requiredImport) {
      const importId = suggestionDbValue.findByProjectPath(requiredImport)
      if (importId) {
        const requiredEntry = suggestionDbValue.get(importId)
        if (requiredEntry) {
          imports.value = imports.value.concat(requiredImports(suggestionDbValue, requiredEntry))
        }
      }
    } else {
      imports.value = imports.value.concat(requiredImports(suggestionDbValue, entry))
    }
    const contributingEntry = contributor != null ? suggestionDbValue.get(contributor) : undefined
    if (suffix && contributingEntry) {
      macroImports.value = macroImports.value.concat({
        code: suffix,
        imports: requiredImports(suggestionDbValue, contributingEntry),
      })
    }
    return Ok()
  }

  /**
   * Move to `codeEditing` because the user accepted their raw input (an unmatched pattern or a
   * literal) rather than a suggestion. Not a mode *pick*, so it does not become the default
   * for the next Component Browser — see {@link setSelectedMode}.
   */
  function switchToCodeEditMode() {
    if (modeLocked.value) return
    appliedSuggestion.value = undefined
    selectedMode.value = 'codeEditing'
  }

  /**
   * User-driven mode change (from the mode menu or the Shift+Enter shortcut). Refuses when the
   * input is mode-locked (i.e. we're editing an existing node and the mode is determined by
   * the node type). When leaving `codeEditing`, the `appliedSuggestion` tracker is cleared so
   * the next entry to `codeEditing` re-derives it from scratch. The picked mode is remembered
   * as the default for Component Browsers opened later in this window.
   */
  function setSelectedMode(mode: ComponentBrowserMode): void {
    if (modeLocked.value) return
    if (selectedMode.value === mode) return
    if (selectedMode.value === 'codeEditing') {
      appliedSuggestion.value = undefined
    }
    selectedMode.value = mode
    lastPickedMode.value = mode
  }

  function inputAfterApplyingSuggestion(entry: SuggestionEntry): {
    newText: string
    requiredImport: ProjectPath | undefined
  } {
    if (sourceNodeIdentifier.value && sourceNodeType.value?.type === 'known') {
      const sourceTypes = sourceNodeType.value.typeInfo.visibleTypes
      if (
        entryHasOwner(entry) &&
        !sourceTypes.find((type) => type.equals(entry.memberOf)) &&
        !sourceNodeType.value.ancestors.find((ancestor) => ancestor.equals(entry.memberOf)) &&
        !entry.memberOf.equals(ANY_TYPE)
      ) {
        return {
          newText: ':' + entryDisplayOwner(entry) + ' . ' + entry.name + ' ',
          requiredImport: entry.memberOf,
        }
      }
      return {
        newText: entry.name + ' ',
        requiredImport: undefined,
      }
    } else if (entryIsStatic(entry)) {
      const code = staticEntryCode(toValue(suggestionDb), entry)
      return {
        newText: code + ' ',
        // A function called by its own name needs its own import, not its owner's.
        requiredImport: code === entry.name ? undefined : entry.memberOf.normalized(),
      }
    } else {
      // Perhaps we will add cases for Type/Con imports, but they are not displayed as suggestion ATM.
      return {
        newText: entry.name + ' ',
        requiredImport: undefined,
      }
    }
  }

  /**
   * List of imports required for applied suggestions.
   *
   * If suggestion was manually edited by the user after accepting, it is not included.
   */
  function importsToAdd(): RequiredImport[] {
    const finalImports: RequiredImport[] = []
    for (const anImport of imports.value) {
      const alreadyAdded = finalImports.some((existing) => requiredImportEquals(existing, anImport))
      const importedIdent =
        anImport.kind == 'Qualified' ?
          qnLastSegment(
            anImport.module.path ?? anImport.module.project ?? ('Main' as Ast.Identifier),
          )
        : anImport.import
      const noLongerNeeded = !text.value.includes(importedIdent)
      if (!noLongerNeeded && !alreadyAdded) {
        finalImports.push(anImport)
      }
    }
    for (const macro of macroImports.value) {
      if (!text.value.includes(macro.code.trim())) continue
      for (const anImport of macro.imports) {
        if (!finalImports.some((existing) => requiredImportEquals(existing, anImport)))
          finalImports.push(anImport)
      }
    }
    return finalImports
  }

  function reset(usage: Usage) {
    const graphDbValue = toValue(graphDb)
    appliedSuggestion.value = undefined
    cbUsage.value = usage
    switch (usage.type) {
      case 'newNode':
        selectedMode.value = modeForNewNode()
        if (usage.sourcePort) {
          const ident = graphDbValue.getOutputPortIdentifier(usage.sourcePort) ?? usage.sourceName
          sourceNodeIdentifier.value = ident != null && Ast.isIdentifier(ident) ? ident : undefined
        } else {
          sourceNodeIdentifier.value = undefined
        }
        text.value = ''
        selection.value = Range.empty
        break
      case 'editNode': {
        const editedNode = graphDbValue.nodeIdToNode.get(usage.node)
        selectedMode.value = 'codeEditing'
        const parsed = extractSourceNode(editedNode?.innerExpr.code() ?? '')
        text.value = parsed.text
        sourceNodeIdentifier.value = parsed.sourceNodeIdentifier
        selection.value = Range.emptyAt(usage.cursorPos - parsed.textOffset)
        break
      }
    }
    imports.value = []
    macroImports.value = []
  }

  /**
   * The mode a freshly-opened Component Browser starts in: the one the user last picked, else
   * component browsing.
   */
  function modeForNewNode(): ComponentBrowserMode {
    return lastPickedMode.value ?? 'componentBrowsing'
  }

  function extractSourceNode(expression: string) {
    const sourceNodeMatch = /^([^.]+)\.(.*)$/.exec(expression)
    const matchedSource = sourceNodeMatch?.[1]
    const matchedCode = sourceNodeMatch?.[2]
    if (
      matchedSource != null &&
      Ast.isIdentifier(matchedSource) &&
      matchedCode != null &&
      toValue(graphDb).resolveIdentifier(matchedSource, block.value)
    )
      return {
        text: matchedCode,
        textOffset: matchedSource.length + 1,
        sourceNodeIdentifier: matchedSource,
      }
    return { text: expression, textOffset: 0, sourceNodeIdentifier: undefined }
  }

  /** The input as a session replacement carries it over (`viewCarryOver.ts`). */
  function capture(): CarriedComponentBrowserInput {
    return {
      text: text.value,
      selection: { from: selection.value.from, to: selection.value.to },
      mode: selectedMode.value,
      selfArgument: sourceNodeIdentifier.value,
    }
  }

  /**
   * Put back an input carried over a session replacement, after {@link reset}. The mode is set as
   * it was, not picked: it does not become the default for later Component Browsers. A mode the
   * usage locks is kept as {@link reset} chose it.
   */
  function restore(saved: CarriedComponentBrowserInput) {
    if (!modeLocked.value) {
      selectedMode.value = saved.mode
    }
    const selfArgument = saved.selfArgument
    sourceNodeIdentifier.value =
      selfArgument != null && Ast.isIdentifier(selfArgument) ? selfArgument : undefined
    text.value = saved.text
    selection.value =
      Range.tryFromBounds(saved.selection.from, saved.selection.to)?.clip(
        Range.fromStartAndLength(0, saved.text.length),
      ) ?? Range.emptyAt(saved.text.length)
  }

  function applySourceNode(text: string) {
    return sourceNodeIdentifier.value ?
        `${sourceNodeIdentifier.value}${selfArgSeparator(text)}${text}`
      : text
  }

  return proxyRefs({
    /** The current input's displayed text (code, excluding any initial self argument). */
    text: readonly(text),
    /** The current input's displayed text and selection. */
    content: contentModel,
    /** The current input's full code. */
    code: computed(() => applySourceNode(text.value)),
    /** The current interpretation of the input under the selected mode. See {@link ComponentBrowserInterpretation}. */
    interpretation,
    /** The user-selected mode tag (drives {@link interpretation}). */
    selectedMode: readonly(selectedMode),
    /** When `true`, the mode is determined by `usage` (an existing node's type) and cannot be changed. */
    modeLocked,
    /** Initial self argument to place before the displayed text in the inserted code. */
    selfArgument: sourceNodeIdentifier,
    /** The current selection (or cursor position if start is equal to end). */
    selection,
    /** Re-initializes the input for given usage. */
    reset,
    capture,
    restore,
    /** Apply given suggested entry to the input. It will switch mode to code editing. */
    applySuggestion,
    /** Switch to code edit mode with input as-is */
    switchToCodeEditMode,
    /** Change the selected mode; refuses when {@link modeLocked} is `true`. */
    setSelectedMode,
    /** A list of imports to add when the suggestion is accepted. */
    importsToAdd,
  })
}
