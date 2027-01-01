/** @file The rectangle of a node with what is open on it. */
import { nodeBox } from '$/providers/openedProjects/graph/nodeBox'
import { visualizationSize } from '@/components/GraphEditor/GraphVisualization/visualizationSize'
import { Vec2 } from '@/util/data/vec2'
import { expect, test } from 'vitest'
import type { VisualizationMetadata } from 'ydoc-shared/yjsModel'

const SHOWN: VisualizationMetadata = {
  identifier: null,
  visible: true,
  width: null,
  height: null,
}

test('the visualization sits under the node and may be wider', () => {
  expect(nodeBox(new Vec2(10, 20), new Vec2(100, 32), undefined)).toEqual({
    left: 10,
    top: 20,
    right: 110,
    bottom: 52,
  })
  expect(nodeBox(new Vec2(10, 20), new Vec2(100, 32), SHOWN)).toEqual({
    left: 10,
    top: 20,
    right: 210,
    bottom: 202,
  })
  expect(nodeBox(new Vec2(0, 0), new Vec2(100, 32), { ...SHOWN, visible: false })).toEqual({
    left: 0,
    top: 0,
    right: 100,
    bottom: 32,
  })
})

test('an open frame is measured from the node top, and widens the box', () => {
  expect(nodeBox(new Vec2(0, 0), new Vec2(100, 32), undefined, new Vec2(240, 132))).toEqual({
    left: 0,
    top: 0,
    right: 240,
    bottom: 132,
  })
})

test("with a frame open, the host's visualization is attached under the frame, at least as wide", () => {
  const vis = { ...SHOWN, width: 300, height: 150 }
  const viz = visualizationSize(300, 150, 100)
  expect(nodeBox(new Vec2(0, 0), new Vec2(100, 32), vis, new Vec2(240, 132))).toEqual({
    left: 0,
    top: 0,
    right: Math.max(240, viz.x),
    bottom: 132 + viz.y,
  })
})
