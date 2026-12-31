<script setup lang="ts">
import { useCurrentProject } from '$/components/WithCurrentProject.vue'
import { requiredImportsForTypeName } from '$/providers/openedProjects/module/imports'
import { holdingCall, inRows, savedCallOpen } from '$/providers/openedProjects/graph/argumentRows'
import { functionFrameOf } from '$/providers/openedProjects/graph/functionFrame'
import { asNodeId, type MethodCallInfo } from '$/providers/openedProjects/graph/graphDatabase'
import {
  Score,
  WidgetInput,
  defineWidget,
  widgetProps,
  type HandledUpdate,
  type WidgetUpdate,
} from '$/providers/openedProjects/widgetRegistry'
import { proxyRefs } from '$/utils/reactivity'
import NodeWidget from '@/components/GraphEditor/NodeWidget.vue'
import {
  formatTypeForPathUpdate,
  trackFormatConfig,
} from '@/components/GraphEditor/widgets/WidgetFunction/formatForPath'
import {
  hiddenParameters,
  insertPrefixArgument,
  type HiddenParameter,
} from '@/components/GraphEditor/widgets/WidgetFunction/hiddenParameters'
import ArgumentRowsToggle from '@/components/GraphEditor/widgets/WidgetFunction/ArgumentRowsToggle.vue'
import ParameterMenu from '@/components/GraphEditor/widgets/WidgetFunction/ParameterMenu.vue'
import { createFunction } from '@/components/GraphEditor/widgets/WidgetFunctionCreate/createFunction'
import { functionWouldBeFrame } from '@/components/GraphEditor/widgets/WidgetFunctionCreate/createMatch'
import {
  getPotentialModuleFunctionPointer,
  useWidgetFunctionCallInfo,
} from '@/components/GraphEditor/widgets/WidgetFunction/widgetFunctionCallInfo'
import { injectCallRows, provideCallRows, useRowsLayout } from '@/providers/argumentRow'
import { injectFunctionInfo, prefixCallsOf, provideFunctionInfo } from '@/providers/functionInfo'
import { injectWidgetTree } from '@/providers/widgetTree'
import { assert, assertUnreachable } from '@/util/assert'
import { Ast } from '@/util/ast'
import {
  ArgumentApplication,
  ArgumentApplicationKey,
  ArgumentAst,
  ArgumentPlaceholder,
  getMethodCallInfoRecursively,
} from '@/util/callTree'
import { partitionPoint } from '@/util/data/array'
import { methodPointerEquals, type MethodPointer } from '@/util/methodPointer'
import { isIdentifier } from '@/util/qualifiedName'
import { useToast } from '@/util/toast'
import { Err, Ok } from 'enso-common/src/utilities/data/result'
import { computed, nextTick, ref, toRef, useTemplateRef, watchEffect } from 'vue'
import { FunctionName } from './WidgetFunctionName.vue'

const props = defineProps(widgetProps(widgetDefinition))
const {
  store: project,
  projectNames: projectNames,
  module,
  graph,
  suggestionDb,
  typeDefaults,
  schemaCache,
  staticAnswers,
} = useCurrentProject()

const argumentRefused = useToast.error()

const exprInfo = computed(() => graph.value.db.getExpressionInfo(props.input.value.externalId))
const outputType = computed(() => exprInfo.value?.typeInfo?.primaryType)

const { methodCallInfo, application, subject, subjectInfo } = useWidgetFunctionCallInfo(
  () => props.input,
  () => graph.value.db,
  project,
  projectNames,
  () => suggestionDb.value.groups,
  () => typeDefaults.value,
  () => schemaCache.value,
  () => staticAnswers.value,
  () => suggestionDb.value.entries,
)

// A file dropped on the graph (#489) matches the format options a node here has already loaded.
// Withdrawn when this call's configuration changes or the node goes away.
const formatConfigKey = Symbol('formatConfig')
watchEffect((onCleanup) => {
  if (application.value instanceof ArgumentApplication) {
    onCleanup(trackFormatConfig(project.value.id, formatConfigKey, application.value))
  }
})

provideFunctionInfo(
  proxyRefs({
    prefixCalls: computed(() => prefixCallsOf(props.input.value)),
    callInfo: methodCallInfo,
    outputType,
    subject,
    subjectInfo,
  }),
)

const innerInput = computed(() => {
  let input: WidgetInput
  if (application.value instanceof ArgumentApplication) {
    input = application.value.toWidgetInput()
  } else {
    input = { ...props.input }
  }
  const callInfo = methodCallInfo.value
  if (callInfo) {
    input[CallInfo] = callInfo
    if (
      !(ArgumentApplicationKey in input) &&
      (input.value instanceof Ast.PropertyAccess || input.value instanceof Ast.Ident)
    ) {
      const methodPointer = callInfo.methodCall.methodPointer
      const definition = module.value.getMethodAst(methodPointer)
      if (definition.ok) {
        input[FunctionName] = {
          editableNameExpression: definition.value.name.externalId,
          methodPointer,
          requireUserAction: true,
        }
      }
    }
  }
  return input
})

/**
 * The parameters this call's ＋ menu offers: the unset ones with a default, which the tree hides.
 * Selecting the node does not show them, except those the method's front matter marks `selected`;
 * the menu is the way to reach them.
 */
const hidden = computed(() => (application.value ? hiddenParameters(application.value) : []))

const tree = injectWidgetTree(true)
const parentCall = injectFunctionInfo(true)

// === Argument rows ===

const root = useTemplateRef<HTMLElement>('root')
const holder = injectCallRows(true)
const nodeId = computed(() => (tree?.externalId != null ? asNodeId(tree.externalId) : undefined))
/** The call is the node's outermost: the one the node's own state opens. */
const outermost = computed(() => {
  const expression = nodeId.value && graph.value.db.nodeIdToNode.get(nodeId.value)?.innerExpr
  return expression != null && Ast.unwrapGroups(expression).id === props.input.value.id
})
/** The call shows an argument written after its name: there is something to put in rows. */
const showsPrefixArgument = computed(() => {
  const app = application.value
  if (!(app instanceof ArgumentApplication) || app.appTree instanceof Ast.OprApp) return false
  for (const { argument } of app.iterApplications()) if (!argument.isHidden(true)) return true
  return false
})
/** The call is an argument of a call that is in rows. */
const heldInRows = computed(
  () =>
    holder != null && holder.rows.value && holdingCall(props.input.value) === holder.callId.value,
)
const rows = computed(
  () =>
    showsPrefixArgument.value &&
    inRows({
      nodeOpen: tree?.argumentRows ?? false,
      // `tree.argumentRows` is false while a frame hangs from the node.
      frameOpen: false,
      parentInRows: heldInRows.value,
      saved: savedCallOpen(props.input.value),
      depth: outermost.value ? 0 : 1,
      // An operand is held by no call: see `holdingCall`.
      inOperatorChain: false,
    }),
)
/** The node's icon is drawn in front of the call's name, inside the call (`WidgetSelfAccessChain`). */
const iconInside = computed(() => outermost.value && tree?.primaryApplication.function != null)

const layout =
  holder?.layout ??
  useRowsLayout(
    root,
    () => tree?.rootElement,
    () => rows.value,
  )
const callName = computed(() => {
  let called: Ast.Ast = Ast.unwrapGroups(props.input.value)
  while (called instanceof Ast.App) called = Ast.unwrapGroups(called.function)
  return called instanceof Ast.PropertyAccess ? called.rhs.code() : called.code()
})
provideCallRows({
  callId: toRef(() => props.input.value.id),
  name: callName,
  rows,
  outermost,
  toggle: toggleRows,
  layout,
})

watchEffect((onCleanup) => {
  const id = outermost.value ? nodeId.value : undefined
  if (id == null || !showsPrefixArgument.value) return
  const { nodeShowsArguments } = graph.value
  nodeShowsArguments.add(id)
  onCleanup(() => nodeShowsArguments.delete(id))
})

/** The node was put on one line with the keyboard: its arrow stays while it has the focus. */
const keepToggle = ref(false)
/**
 * The arrow after a call on one line. The node's own shows while the node is selected, as the ＋
 * does (in rows it is always there, on the first line: `WidgetApplication.vue`); a nested call's
 * always, where the call can be opened.
 */
const showToggle = computed(() => {
  if (rows.value || !showsPrefixArgument.value) return false
  if (heldInRows.value || keepToggle.value) return true
  return (
    outermost.value &&
    !!tree?.showDetails &&
    nodeId.value != null &&
    graph.value.canOpenRows(nodeId.value)
  )
})

function toggleRows() {
  if (nodeId.value == null) return
  const open = !rows.value
  const active = document.activeElement
  const focused =
    active?.matches('[data-testid="toggle-argument-rows"]') && root.value?.contains(active)
  keepToggle.value = !open && !!focused
  if (outermost.value) graph.value.setArgumentRows([nodeId.value], open)
  else graph.value.setCallRows(nodeId.value, props.input.value.id, open)
  // The arrow is drawn in another place now. The first inside the call is its own: on its first
  // line when it is in rows; on one line it is the only one.
  if (focused)
    void nextTick(() =>
      root.value
        ?.querySelector<HTMLElement>('[data-testid="toggle-argument-rows"]')
        ?.focus({ preventScroll: true }),
    )
}

/**
 * The ＋ shows only while the node is selected (the only selected node). In rows it is always there:
 * selecting a node must not change its height.
 */
const showParameterMenu = computed(
  () => hidden.value.length > 0 && (rows.value || !!tree?.showDetails),
)
/**
 * Whether the menu offers to create the function of an argument that takes one: under the rules of
 * the `+` of a shown argument, and only while the call has no function yet, or the node's frame
 * would be that one and not the new one.
 */
const canCreateFunction = computed(() => {
  const expression = nodeId.value && graph.value.db.nodeIdToNode.get(nodeId.value)?.innerExpr
  return (
    expression != null &&
    functionWouldBeFrame(graph.value.db, nodeId.value, prefixCallsOf(props.input.value)) &&
    functionFrameOf(expression) == null
  )
})

/** Create the function of a hidden parameter, which is written as a named argument. */
function createParameterFunction(parameter: HiddenParameter) {
  const hostId = tree?.externalId
  if (hostId == null || parameter.functionType == null) return
  void createFunction(graph.value, hostId, parameter.functionType, (edit, lambda) =>
    applyArgUpdate(
      {
        edit,
        portUpdate: { origin: parameter.portId, value: lambda },
        directInteraction: true,
      },
      true,
    ),
  )
}

/**
 * A call inside another call's argument. It is drawn as an outlined group, so that its ＋, after
 * its own last argument, clearly belongs to it; the outermost call's ＋ ends the node.
 */
const nested = computed(
  () =>
    parentCall != null &&
    application.value instanceof ArgumentApplication &&
    // An operator level is part of a chain (flat, or a capsule), unless it has a ＋ to own.
    (!(application.value.appTree instanceof Ast.OprApp) || hidden.value.length > 0),
)

/** Insert a hidden parameter with its default value's code. It is always written as a named argument. */
function insertParameter(parameter: HiddenParameter) {
  // A written default like `Auto_Detect` needs its import, in the same edit.
  module.value.edit((edit) => {
    const written = Ast.parseExpression(parameter.defaultCode, edit)
    if (written) module.value.addDetectedImports(edit, written)
    return applyArgUpdate(
      {
        edit,
        portUpdate: { origin: parameter.portId, value: parameter.defaultCode },
        directInteraction: true,
      },
      true,
    )
  })
}

/**
 * With `format` on `Auto_Detect`, a change of the `path` argument also adds the import of the
 * library whose format reads that file (`WidgetFunction/formatForPath.ts`), in the same edit, so
 * that one undo removes both. Then the update is processed as before.
 */
function handleArgUpdate(update: WidgetUpdate): HandledUpdate {
  const app = application.value
  const formatType =
    app instanceof ArgumentApplication ? formatTypeForPathUpdate(app, update) : undefined
  const imports =
    formatType ?
      requiredImportsForTypeName(
        suggestionDb.value.entries,
        projectNames.value,
        suggestionDb.value.libraryPublicTypes,
        formatType,
      )
    : undefined
  if (!imports?.length) return applyArgUpdate(update)
  const withImports = (edit: Ast.MutableModule) => {
    module.value.addMissingImports(edit, imports)
    return applyArgUpdate({ ...update, edit })
  }
  return update.edit ? withImports(update.edit) : module.value.edit(withImports)
}

/**
 * Process an argument value update. Takes care of inserting assigned placeholder values, as well as
 * handling deletions of arguments and rewriting the applications to named as appropriate. With
 * `forceNamed`, an inserted placeholder value is always written as a named argument.
 */
function applyArgUpdate(update: WidgetUpdate, forceNamed: boolean = false): HandledUpdate {
  const app = application.value
  if (update.portUpdate && app instanceof ArgumentApplication) {
    if (!('value' in update.portUpdate)) {
      if (!Ast.isAstId(update.portUpdate.origin))
        console.error('Tried to set metadata on arg placeholder. This is not implemented yet!')
      return props.updateCallback(update)
    }
    const {
      portUpdate: { value, origin },
      directInteraction,
    } = update

    const applyInEdit = (edit: Ast.MutableModule) => {
      // Find the updated argument by matching origin port/expression with the appropriate argument.
      // We are interested only in updates at the top level of the argument AST. Updates from nested
      // widgets do not need to be processed at the function application level.
      const applications = [...app.iterApplications()]
      const argAppIndex = applications.findIndex(
        (app) => 'portId' in app.argument && app.argument.portId === origin,
      )
      const argApp = applications[argAppIndex]

      // Perform appropriate AST update, either insertion or deletion.
      if (value != null && argApp?.argument instanceof ArgumentPlaceholder) {
        /* Case: Inserting value to a placeholder. */
        const newArg = value instanceof Ast.Ast ? value : Ast.parseExpression(value, edit)!
        if (argApp.appTree instanceof Ast.OprApp) {
          edit.getVersion(argApp.appTree)[argApp.argument.index === 0 ? 'setLhs' : 'setRhs'](newArg)
        } else {
          // The parameter a function of this call fills, as the graph store reads the call: asked
          // only when the argument must be written before a function of several lines.
          const filledParameter = (lambda: Ast.AstId) =>
            graph.value.frameParameterFilled(props.input.value, lambda)
          const inserted = insertPrefixArgument(
            edit,
            argApp.appTree,
            argApp.argument,
            newArg,
            forceNamed,
            filledParameter,
          )
          if (!inserted.ok) {
            // Nothing was written: the edit is given up, and the user is told why.
            const reason = String(inserted.error.payload)
            argumentRefused.show(`Could not set the argument: ${reason}`)
            return Err(reason)
          }
        }
        return props.updateCallback({ edit, directInteraction })
      } else if (value == null && argApp?.argument instanceof ArgumentAst) {
        /* Case: Removing existing argument. */

        // HACK: Temporarily modify expression info to include the deleted argument on a list, so it
        // immediately appears back as a placeholder after deletion, before the engine respones.
        // The engine will soon send another expression update, overwriting this change anyway.
        //
        // This update is unfortunately not saved in the undo stack. Undoing and redoing the edit will
        // still cause the placeholder to glitch out temporarily, but this is good enough for now.
        // Proper fix would involve adding a proper "optimistic response" mechanism that can also be
        // saved in the undo transaction.
        const deletedArgIdx = argApp.argument.index
        if (deletedArgIdx != null && methodCallInfo.value) {
          // Grab original expression info data straight from DB, so we modify the original state.
          const notAppliedArguments = graph.value.db.getExpressionInfo(
            methodCallInfo.value.methodCallSource,
          )?.methodCall?.notAppliedArguments
          if (notAppliedArguments != null) {
            const insertAt = partitionPoint(notAppliedArguments, (i) => i < deletedArgIdx)
            if (notAppliedArguments[insertAt] != deletedArgIdx) {
              // Insert the deleted argument back to the method info. This directly modifies observable
              // data in `ComputedValueRegistry`. That's on purpose.
              notAppliedArguments.splice(insertAt, 0, deletedArgIdx)
            }
          }
        }

        if (argApp.appTree instanceof Ast.App && argApp.appTree.argumentName != null) {
          /* Case: Removing named prefix argument. */

          // Named argument can always be removed immediately. Replace the whole application with its
          // target, effectively removing the argument from the call.
          const func = edit.getVersion(argApp.appTree.function).take()
          return props.updateCallback({
            edit,
            portUpdate: {
              value: func,
              origin: argApp.appTree.id,
            },
            directInteraction,
          })
        } else if (argApp.appTree instanceof Ast.OprApp) {
          /* Case: Removing infix application. */

          // Infix application is removed as a whole. Only the target is kept.
          if (argApp.appTree.lhs) {
            const lhs = edit.getVersion(argApp.appTree.lhs).take()
            return props.updateCallback({
              edit,
              portUpdate: {
                value: lhs,
                origin: argApp.appTree.id,
              },
              directInteraction,
            })
          } else {
            return Err('Cannot remove operand of infix without target')
          }
        } else if (argApp.appTree instanceof Ast.App && argApp.appTree.argumentName == null) {
          /* Case: Removing positional prefix argument. */

          // Since the update of this kind can affect following arguments, it may be necessary to
          // replace the AST for multiple levels of application.

          // Traverse the application chain, starting from the outermost application and going
          // towards the innermost target.
          for (const innerApp of applications) {
            if (innerApp.appTree.id === argApp.appTree.id) {
              // Found the application with the argument to remove. Skip the argument and use the
              // application target's code. This is the final iteration of the loop.
              const appTree = edit.getVersion(argApp.appTree)
              if (graph.value.db.isNodeId(appTree.externalId)) {
                // If the modified application is a node root, preserve its identity and metadata.
                appTree.updateValue((appTree) => appTree.function.take())
              } else {
                appTree.update((appTree) => appTree.function.take())
              }
              return props.updateCallback({ edit, directInteraction })
            } else {
              // Process an argument to the right of the removed argument.
              assert(innerApp.appTree instanceof Ast.App)
              const infoName = innerApp.argument.argInfo?.name
              // Positional arguments following the deleted argument must all be rewritten to named.
              if (infoName && isIdentifier(infoName) && !innerApp.appTree.argumentName) {
                edit.getVersion(innerApp.appTree).setArgumentName(infoName)
              }
            }
          }
          assertUnreachable()
        } else if (value == null && argApp.argument instanceof ArgumentPlaceholder) {
          /* Case: Removing placeholder value. */
          // Do nothing. The argument already doesn't exist, so there is nothing to update.
          return Ok()
        }
      }
      // Any other case is handled by the default handler.
      return props.updateCallback({ ...update, edit })
    }
    if (update.edit) return applyInEdit(update.edit)
    else return module.value.edit(applyInEdit)
  }
  return props.updateCallback(update)
}
</script>
<script lang="ts">
export const CallInfo: unique symbol = Symbol.for('WidgetInput:CallInfo')
declare module '$/providers/openedProjects/widgetRegistry' {
  export interface WidgetInput {
    [CallInfo]?: MethodCallInfo
  }
}

export const WidgetInputIsSpecificMethodCall =
  (methodPointer: MethodPointer) =>
  (
    input: WidgetInput,
  ): input is WidgetInput & { value: Ast.App | Ast.Ident | Ast.PropertyAccess | Ast.OprApp } => {
    const callInfo = input[CallInfo]
    // No need to check for AST type, since CallInfo depends on WidgetFunction being matched first.
    return callInfo != null && methodPointerEquals(callInfo.methodCall.methodPointer, methodPointer)
  }

export const widgetDefinition = defineWidget(
  WidgetInput.isFunctionCall,
  {
    priority: 200,
    score: (props, db) => {
      // If ArgumentApplicationKey is stored, we already are handled by some WidgetFunction.
      if (props.input[ArgumentApplicationKey]) return Score.Mismatch
      const ast = props.input.value
      if (ast.id == null) return Score.Mismatch
      const prevFunctionState = injectFunctionInfo(true)

      // It is possible to try to render the same function application twice, e.g. when detected an
      // application with no arguments applied yet, but the application target is also an infix call.
      // In that case, the reentrant call method info must be ignored to not create an infinite loop,
      // and to resolve the infix call as its own application.
      // We only render the function widget on the application chain’s top-level.
      if (prevFunctionState?.prefixCalls.has(ast.id)) return Score.Mismatch

      if (ast instanceof Ast.App || ast instanceof Ast.OprApp) return Score.Perfect
      if (getMethodCallInfoRecursively(ast, db)) return Score.Perfect
      if (
        ast instanceof Ast.PropertyAccess ||
        (ast instanceof Ast.Ident && !(ast.parent() instanceof Ast.PropertyAccess))
      ) {
        // Apply WidgetFunction to simple non-application expressions that represent an existing module-local function,
        // even if it wasn't evaluated yet (i.e. we don't have up-to-date expression data yet).
        const currentProject = useCurrentProject(true)
        const projectPath = currentProject?.store.value.moduleProjectPath
        if (currentProject && projectPath?.ok) {
          const names = currentProject.projectNames
          const potentialMethod = getPotentialModuleFunctionPointer(
            ast,
            projectPath.value,
            names,
            db,
          )
          if (potentialMethod && currentProject.module.value.hasMethod(potentialMethod.name))
            return Score.Perfect
        }
      }

      return Score.Mismatch
    },
  },
  import.meta.hot,
)
</script>

<template>
  <!-- On one line, the outermost call's element has no box: its parts are laid out where it is. -->
  <div
    ref="root"
    class="WidgetFunction"
    :class="{
      nestedCall: nested,
      widgetParent: nested && !rows,
      widgetRounded: nested && !rows,
      argumentRows: rows,
      iconInside: rows && iconInside,
    }"
  >
    <NodeWidget :input="innerInput" :updateCallback="handleArgUpdate" />
    <ParameterMenu
      v-if="showParameterMenu"
      :port="props.input.value.id"
      :parameters="hidden"
      :nested="nested"
      :canCreateFunction="canCreateFunction"
      @pick="insertParameter"
      @createFunction="createParameterFunction"
    />
    <ArgumentRowsToggle
      v-if="showToggle"
      :open="false"
      :callName="callName"
      @toggle="toggleRows"
      @blur="keepToggle = false"
    />
  </div>
</template>

<style scoped>
.WidgetFunction:not(.nestedCall, .argumentRows) {
  display: contents;
}

.nestedCall:not(.argumentRows) {
  gap: var(--widget-token-pad-unit);
  /* An outline that takes no space, so a nested call is as high as a port at any depth. */
  box-shadow: inset 0 0 0 1px color-mix(in srgb, currentColor 30%, transparent);
  border-radius: var(--node-port-border-radius);
}

/*
 * The arguments in rows: the call's own line, then a line for each argument, its name in one column
 * and its value in the last. The column between them is for a widget query's note. Every box of an
 * argument that holds its name shares these columns (`base.css`, "Argument rows").
 */
.argumentRows {
  --rows-indent: 0px;
  display: grid;
  /* What is wider than its row's columns (the call's own line) widens the last one only. */
  grid-template-columns: max-content max-content minmax(max-content, 1fr);
  grid-auto-rows: minmax(var(--node-port-height), auto);
  row-gap: 4px;
  justify-content: start;
  align-items: start;
  padding-left: var(--rows-indent);

  &:not(.nestedCall) {
    padding-bottom: 4px;
  }
  /* The rows start under the call's name, after the icon and its gap. */
  &.iconInside {
    --rows-indent: calc(var(--node-port-height) + var(--widget-token-pad-unit));
  }
  /* A nested call's rows stand further right, behind a thin line. */
  &.nestedCall {
    --rows-indent: 22px;
    position: relative;
    &:before {
      content: '';
      position: absolute;
      left: 11px;
      top: calc(var(--node-port-height) + 4px);
      bottom: 0;
      width: 1px;
      background: color-mix(in srgb, currentColor 30%, transparent);
    }
  }

  /* The ＋ has a line of its own. */
  > :deep(.parameterMenuButton) {
    grid-column: 1 / -1;
    align-self: center;
    margin-left: 0;
  }
}
</style>
