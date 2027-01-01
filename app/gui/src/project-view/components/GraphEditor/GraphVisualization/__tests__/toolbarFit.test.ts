import { itemsThatFit } from '@/components/GraphEditor/GraphVisualization/toolbarFit'
import { describe, expect, test } from 'vitest'

const SIZES = { gap: 12, more: 16 }
const buttons = [16, 16, 16]

describe('itemsThatFit', () => {
  test.each([
    // All of them, with no button of the menu to make room for.
    [72, 3],
    // The third does not fit whole, and the button takes the room of the second.
    [71, 1],
    [72 - 16, 1],
    [43, 0],
    [0, 0],
  ])('in %d px shows %d', (available, shown) => {
    expect(itemsThatFit(buttons, available, SIZES)).toBe(shown)
  })

  test('keeps the order: a small item after a wide one that does not fit goes with it', () => {
    expect(itemsThatFit([16, 200, 16], 120, SIZES)).toBe(1)
  })

  test('shows nothing of an empty toolbar', () => {
    expect(itemsThatFit([], 100, SIZES)).toBe(0)
  })
})
