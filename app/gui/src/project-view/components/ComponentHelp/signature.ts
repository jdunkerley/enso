import { staticEntryCode } from '$/providers/openedProjects/module/imports'
import type { SuggestionDb } from '$/providers/openedProjects/suggestionDatabase'
import {
  entryIsStatic,
  type CallableSuggestionEntry,
} from '$/providers/openedProjects/suggestionDatabase/entry'
import { docArguments, type DocArgument } from '@/components/ComponentHelp/arguments'
import { unqualifiedType } from '@/util/typeText'

export { unqualifiedType } from '@/util/typeText'

/**
 * A function's signature drawn as the documentation site draws it, as a component node: its name
 * and its arguments (but `self`), the optional ones apart.
 */
export interface Signature {
  /** A static method or constructor is named as a node calls it, usually with its type (`Date.new`). */
  name: string
  params: DocArgument[]
  /** The unqualified return type. */
  returns: string
  /** The whole signature in text, for screen readers. */
  label: string
}

/** The {@link Signature} of a callable entry, given its return type. */
export function entrySignature(
  db: SuggestionDb,
  entry: CallableSuggestionEntry,
  returnType: string,
): Signature {
  const params = docArguments(entry)
  const returns = unqualifiedType(returnType)
  const name = entryIsStatic(entry) ? staticEntryCode(db, entry) : entry.name
  const detail = (p: DocArgument) => (p.default != null ? `${p.type} = ${p.default}` : p.type)
  return {
    name,
    params,
    returns,
    label: `${name}(${params.map((p) => `${p.name}: ${detail(p)}`).join(', ')}) -> ${returns}`,
  }
}
