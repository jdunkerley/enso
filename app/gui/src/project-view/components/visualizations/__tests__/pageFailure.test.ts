import { expect, test } from 'vitest'
import { nextTick, ref } from 'vue'
import { usePageFailure } from '../TableVisualization/pageFailure'

test('the reason stays while the same paged table is shown', async () => {
  const version = ref(1)
  const paged = ref(true)
  const failure = usePageFailure(() => [version.value, paged.value].join())
  failure.value = 'The rows could not be loaded: refused'
  await nextTick()
  expect(failure.value).toBe('The rows could not be loaded: refused')
})

test('the reason goes when the table is replaced by one sent whole, which asks for no pages', async () => {
  const version = ref(1)
  const paged = ref(true)
  const failure = usePageFailure(() => [version.value, paged.value].join())
  failure.value = 'The rows could not be loaded: refused'
  paged.value = false
  await nextTick()
  expect(failure.value).toBeUndefined()
})

test('the reason goes when another version of the table arrives', async () => {
  const version = ref(1)
  const paged = ref(true)
  const failure = usePageFailure(() => [version.value, paged.value].join())
  failure.value = 'The rows could not be loaded: refused'
  version.value = 2
  await nextTick()
  expect(failure.value).toBeUndefined()
})
