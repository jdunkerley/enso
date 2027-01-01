import { FramePlaces } from '$/providers/openedProjects/graph/framePlaces'
import type { NodeId } from '$/providers/openedProjects/graph/graphDatabase'
import { expect, test } from 'vitest'

const HOST = 'host' as NodeId
const PLACE = { x: 250, y: 120, h: 40, inFrame: true } as const
const SCENE = { x: 900, y: 700 }
const line = (i: number) => `line ${i}` as NodeId

test('a line gets its place back once, with the size it has now', () => {
  const places = new FramePlaces()
  places.left(line(1), HOST)
  places.replace(line(1), PLACE, SCENE)
  places.changed(line(1), { ...SCENE, h: 70, w: 400 })
  expect(places.positionIn(HOST, line(1), { ...SCENE, h: 70, w: 400 })).toEqual({
    ...PLACE,
    h: 70,
    w: 400,
  })
  expect(places.positionIn(HOST, line(1), SCENE)).toEqual(SCENE)
})

test('only the lines that left last are remembered', () => {
  const places = new FramePlaces()
  for (let i = 0; i < 1000; i++) {
    places.left(line(i), HOST)
    places.replace(line(i), PLACE, SCENE)
  }
  expect(places.positionIn(HOST, line(1), SCENE)).toEqual(SCENE)
  expect(places.positionIn(HOST, line(999), SCENE)).toMatchObject({ inFrame: true })
})
