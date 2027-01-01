/** @file Filling a field in a component test. */
import type userEvent from '@testing-library/user-event'

/**
 * Put `text` into a field as one paste, after what is there. `user.type` sends every key, and a
 * form renders again for each: on a busy machine that is most of a form test's time. Type only
 * where the keys are what is tested.
 */
export async function fill(
  user: ReturnType<typeof userEvent.setup>,
  element: Element,
  text: string,
) {
  await user.click(element)
  await user.paste(text)
}
