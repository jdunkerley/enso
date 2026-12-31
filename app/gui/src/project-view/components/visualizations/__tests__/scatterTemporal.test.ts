import {
  temporalBounds,
  temporalDate,
  type TemporalValue,
} from '@/components/visualizations/ScatterplotVisualization/scatterTemporal'
import { expect, test } from 'vitest'

// The values are as `Scatter_Plot.process_to_json_text` sends them.
const date = (year: number, month: number, day: number): TemporalValue => ({
  type: 'Date',
  year,
  month,
  day,
})
const time = (hour: number, minute: number, second: number, nanosecond = 0): TemporalValue => ({
  type: 'Time_Of_Day',
  hour,
  minute,
  second,
  nanosecond,
})
const dateTime = (
  [year, month, day, hour, minute, second]: number[],
  nanosecond = 0,
  id = 'Europe/London',
): TemporalValue => ({
  type: 'Date_Time',
  year: year!,
  month: month!,
  day: day!,
  hour: hour!,
  minute: minute!,
  second: second!,
  nanosecond,
  zone: { id },
})

test('a plot date is its own day, whatever day it is today', () => {
  const drawn = temporalDate(date(2026, 2, 28))
  expect([drawn.getFullYear(), drawn.getMonth(), drawn.getDate()]).toEqual([2026, 1, 28])
  expect([drawn.getHours(), drawn.getMilliseconds()]).toEqual([0, 0])
  expect(temporalDate(time(9, 30, 0, 5_000_000)).getMilliseconds()).toBe(5)
})

test('dates are bounded by the first and the last of them', () => {
  expect(temporalBounds([date(2026, 12, 31), date(2026, 1, 31), date(2026, 2, 28)])).toEqual([
    '(Date.new 2026 1 31)',
    '(Date.new 2026 12 31)',
  ])
})

test('times keep every part of a second', () => {
  expect(temporalBounds([time(23, 59, 59, 999_000_000), time(9, 30, 0, 5_000_000)])).toEqual([
    '(Time_Of_Day.new 9 30 0 nanosecond=5000000)',
    '(Time_Of_Day.new 23 59 59 nanosecond=999000000)',
  ])
  // Less than a millisecond apart.
  expect(temporalBounds([time(12, 0, 0, 500), time(12, 0, 0)])).toEqual([
    '(Time_Of_Day.new 12 0 0)',
    '(Time_Of_Day.new 12 0 0 nanosecond=500)',
  ])
})

test('date-times are written with their zone', () => {
  expect(
    temporalBounds([
      dateTime([2026, 2, 28, 23, 59, 59], 999_000_500),
      dateTime([2026, 1, 31, 10, 30, 0], 123_000_000),
    ]),
  ).toEqual([
    "(Date_Time.new 2026 1 31 10 30 0 nanosecond=123000000 zone=(Time_Zone.parse 'Europe/London'))",
    "(Date_Time.new 2026 2 28 23 59 59 nanosecond=999000500 zone=(Time_Zone.parse 'Europe/London'))",
  ])
})

test('there are no bounds of nothing, nor of date-times in different zones', () => {
  expect(temporalBounds([])).toBeUndefined()
  expect(
    temporalBounds([
      dateTime([2026, 1, 31, 10, 30, 0]),
      dateTime([2026, 12, 31, 0, 0, 0], 0, 'America/New_York'),
    ]),
  ).toBeUndefined()
})
