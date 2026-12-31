/**
 * @file The dates and times of a scatter plot's x axis: the fields Enso sends for each
 * (`to_js_object`), the `Date` a point is drawn at, and the code of the values that bound a set of
 * them.
 */

export interface TemporalValue {
  /** `Date`, `Date_Time` or `Time_Of_Day`. */
  type: string
  year?: number
  month?: number
  day?: number
  hour?: number
  minute?: number
  second?: number
  nanosecond?: number
  zone?: { id: string }
}

/** The wall clock of `value` in the browser's zone; a time of day is on a fixed day. */
export function temporalDate(value: TemporalValue): Date {
  const date = new Date(2000, 0, 1)
  // Set together: set one at a time, the 31st would be moved on by a shorter month before it.
  date.setFullYear(value.year ?? 2000, (value.month ?? 1) - 1, value.day ?? 1)
  date.setHours(
    value.hour ?? 0,
    value.minute ?? 0,
    value.second ?? 0,
    Math.floor((value.nanosecond ?? 0) / 1e6),
  )
  return date
}

function compare(a: TemporalValue, b: TemporalValue) {
  return (
    temporalDate(a).getTime() - temporalDate(b).getTime() ||
    ((a.nanosecond ?? 0) % 1e6) - ((b.nanosecond ?? 0) % 1e6)
  )
}

function code(value: TemporalValue): string {
  const { year, month, day, hour, minute, second, nanosecond, zone } = value
  if (value.type === 'Date') return `(Date.new ${year} ${month} ${day})`
  const fraction = nanosecond ? ` nanosecond=${nanosecond}` : ''
  if (value.type === 'Time_Of_Day')
    return `(Time_Of_Day.new ${hour} ${minute} ${second}${fraction})`
  // The zone is always written: without one Enso takes the zone of the machine that runs it.
  const inZone = zone ? ` zone=(Time_Zone.parse '${zone.id}')` : ''
  return `(Date_Time.new ${year} ${month} ${day} ${hour} ${minute} ${second}${fraction}${inZone})`
}

/**
 * The code of the first and the last of `values`. `undefined` for none, and for date-times of more
 * than one zone: their wall clocks, which the plot shows, are not in their order in time.
 */
export function temporalBounds(values: readonly TemporalValue[]): [string, string] | undefined {
  const [head, ...rest] = values
  if (head == null || rest.some((value) => value.zone?.id !== head.zone?.id)) return undefined
  let first = head
  let last = head
  for (const value of rest) {
    if (compare(value, first) < 0) first = value
    if (compare(value, last) > 0) last = value
  }
  return [code(first), code(last)]
}
