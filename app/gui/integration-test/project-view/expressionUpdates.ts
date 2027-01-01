import type { Page } from 'integration-test/base'
import { setMockCallSampleValues } from 'integration-test/mock/lsHandler'
import type { ExpressionId, ExpressionUpdate, MethodCall } from 'ydoc-shared/languageServerTypes'

export type ExpressionLocator = string | { binding: string; expr: string }

/** Provide method call info for User Defined Function call. */
export async function mockUserDefinedFunctionInfo(
  page: Page,
  expression: ExpressionLocator,
  functionName: string,
  notAppliedArguments: number[] = [],
) {
  await mockMethodCallInfo(page, expression, {
    methodPointer: {
      module: 'local.Mock_Project.Main',
      definedOnType: 'local.Mock_Project.Main',
      name: functionName,
    },
    notAppliedArguments,
  })
}

/** Provide custom method call info for the specific node. */
export async function mockMethodCallInfo(
  page: Page,
  expression: ExpressionLocator,
  methodCallInfo: MethodCall,
) {
  await mockExpressionUpdate(page, expression, { methodCall: methodCallInfo })
}

/** Provide custom expression update for the specific node. */
export async function mockExpressionUpdate(
  page: Page,
  expression: ExpressionLocator,
  update: Partial<ExpressionUpdate>,
) {
  await page.evaluate(
    ({ expression, update }) => (window as any)._mockExpressionUpdate(expression, update),
    { expression, update },
  )
}

/**
 * Make the mock engine send, in the entry of every sampled call, these updates for expressions in a
 * function frame's body (the engine does not send them as expression updates), and answer the
 * selections again with them. The expressions are located as in {@link mockExpressionUpdate}; the
 * frame's host is the node the binding names.
 */
export async function mockFrameBodyValues(
  page: Page,
  values: { expression: ExpressionLocator; update: Partial<ExpressionUpdate> }[],
  unavailable: {
    expression: ExpressionLocator
    reason: 'notExecuted' | 'tailCall' | 'stopped'
  }[] = [],
) {
  // Every expression that reads the same is given the value: which of them is the node's is the
  // graph's business.
  const idsOf = await page.evaluate(
    ({ expressions }) =>
      expressions.map((expression) => (window as any)._mockExpressionIds(expression) as string[]),
    { expressions: [...values, ...unavailable].map(({ expression }) => expression) },
  )
  const updates: ExpressionUpdate[] = values.flatMap(({ update }, index) =>
    idsOf[index]!.map((expressionId) => ({
      expressionId: expressionId as ExpressionId,
      profilingInfo: [],
      fromCache: false,
      payload: { type: 'Value' as const },
      type: [],
      hiddenType: [],
      ...update,
    })),
  )
  const missing = unavailable.flatMap(({ reason }, index) =>
    idsOf[values.length + index]!.map((expressionId) => ({ expressionId, reason })),
  )
  setMockCallSampleValues(
    () => updates,
    () => missing,
  )
}
