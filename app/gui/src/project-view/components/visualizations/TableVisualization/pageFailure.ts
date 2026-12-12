import { ref, watch, type Ref } from 'vue'

/**
 * Why the last page of rows could not be fetched, shown over the grid; undefined while it can.
 *
 * The reason belongs to the table the page was asked of. It is dropped when that table is replaced
 * (`tableKey` changes: another version of the data, or data that is no longer paged), because a
 * table sent whole asks for no pages, so no successful page would ever clear it.
 */
export function usePageFailure(tableKey: () => unknown): Ref<string | undefined> {
  const failure = ref<string>()
  watch(tableKey, () => (failure.value = undefined))
  return failure
}
