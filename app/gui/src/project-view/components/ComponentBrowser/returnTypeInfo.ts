import { TypeInfo } from '$/providers/openedProjects/project/computedValueRegistry'
import { parseAbsoluteProjectPathRaw, type AbsoluteProjectPath } from '@/util/projectPath'
import { hasTopLevelArrow, splitTopLevel, unwrapBrackets } from '@/util/typeText'

/** The type an operand of an intersection stands for, if it is a single, named type. */
function operandType(operand: string): AbsoluteProjectPath | undefined {
  const text = unwrapBrackets(operand)
  if (splitTopLevel(text, '|').length > 1 || hasTopLevelArrow(text)) return undefined
  // An applied type, `Vector Text`, is a value of its head type.
  const head = text.split(' ')[0]
  if (head == null || head.startsWith('(')) return undefined
  const parsed = parseAbsoluteProjectPathRaw(head)
  return parsed.ok ? parsed.value : undefined
}

/**
 * Type information for a suggestion's return type as the engine prints it. An intersection such as
 * `Standard.Base.Table.Table & Standard.Base.Any.Any` is a value of every one of its types, so each
 * operand that is a single named type (or an application of one) is a visible type. A union is a
 * value of one of its types, which is not known, so it gives no type information. Neither does a
 * function type, which is not a value of any of the types in it: the arrow binds loosest, so
 * `Text & Any -> Integer` is a function, and is recognised before the type is split.
 */
export function returnTypeInfo(returnType: string): TypeInfo | undefined {
  const text = unwrapBrackets(returnType.trim())
  if (hasTopLevelArrow(text)) return undefined
  if (splitTopLevel(text, '|').length > 1) return undefined
  const types = splitTopLevel(text, '&').flatMap((operand) => {
    const type = operandType(operand)
    return type ? [type] : []
  })
  return TypeInfo.fromParsedTypes(types, [])
}
