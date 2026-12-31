/**
 * @file A page's say in which help texts show in place: the settings search uses it to show the
 * explanation it matched.
 */
import { computed, inject, provide, type InjectionKey } from 'vue'

/** Whether the help of `subject` is being looked for, so that it shows without its (i). */
export type HelpSearch = (help: string, subject: string) => boolean

const HELP_SEARCH: InjectionKey<() => HelpSearch> = Symbol('help search')

/** Show in place the help texts below this component that `search` returns picks. */
export function provideHelpSearch(search: () => HelpSearch) {
  provide(HELP_SEARCH, search)
}

/** Whether the help of `subject` is to show in place. */
export function useHelpIsSought(help: () => string, subject: () => string) {
  const search = inject(HELP_SEARCH, undefined)
  return computed(() => search?.()(help(), subject()) ?? false)
}
