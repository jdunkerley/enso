/**
 * @file A few runs of {@link fuzz} with fixed seeds, or many of them, with a table of the results:
 *
 *     ENSO_FUZZ_RUNS=150 corepack pnpm --filter ydoc-server exec vitest run src/__tests__/guiFuzz.test.ts
 *
 * Every run is to end with the right text. Of those with a GUI that does not say which changes it has,
 * or with two GUIs, some 2 in 100 fail (Note [Edits Made Before The GUI Got A Change]).
 */
import { describe, expect, test, vi } from 'vitest'
import { fuzz, type FuzzOptions } from './guiFuzz'

await vi.hoisted(async () => (await import('./seededRandom')).installSeededCrypto())

const RUNS = Number(process.env.ENSO_FUZZ_RUNS ?? 0)
const FROM = Number(process.env.ENSO_FUZZ_FROM ?? 1)

const PROFILES: Record<string, FuzzOptions> = {
  plain: {},
  'quick connection': { maxDown: 100, maxUp: 50, pace: 80, flush: true },
  'versions saved': { flush: true },
  'answers held back': { hold: true, flush: true },
  'uneven delays': { jitter: true },
  'slow server': { cost: 60, flush: true, maxDown: 2000 },
  'edits refused': { refuse: true, flush: true },
  'session ends at once': { endAtOnce: true },
  'connection lost': { reconnect: true },
  'socket lost': { reconnect: true, hasSocket: true, maxDown: 1500, maxUp: 1500, pace: 80 },
  'socket lost, quick connection': {
    reconnect: true,
    hasSocket: true,
    maxDown: 400,
    maxUp: 400,
    pace: 60,
  },
  'long module': { methods: 4, linesInMethod: 150 },
  'server started again': { restart: true, flush: true },
  'silent GUI': { isSilent: true },
  'another GUI is open': { isWatched: true },
}

describe.runIf(RUNS > 0)('A person and another program change a file, at random', () => {
  test.each(Object.entries(PROFILES))('%s', { timeout: 3_600_000 }, async (name, options) => {
    const failures: string[] = []
    for (let seed = FROM; seed < FROM + RUNS; seed++) {
      const problems = await fuzz(seed, options).catch((error) => [String(error)])
      if (problems.length > 0) failures.push(`  seed ${seed}: ${problems.slice(0, 4).join(', ')}`)
    }
    console.info(`FUZZ ${name}: ${RUNS - failures.length} of ${RUNS}\n${failures.join('\n')}`)
    const isGuessed = options.isSilent || options.isWatched
    expect(failures.length).toBeLessThanOrEqual(isGuessed ? Math.ceil(RUNS * 0.08) : 0)
  })
})

/**
 * What once went wrong: the first eight before `GuiState` followed the GUI's repairs, the next one
 * while a line added above one that the file changed was put below it, the others before the GUI said
 * which changes it has. Those with a socket did so before updates waited until both sides had caught up,
 * or before what an edit lost to a later change stayed in `GuiState`.
 */
const SEEDS: [profile: string, seed: number][] = [
  ['plain', 92],
  ['quick connection', 16],
  ['versions saved', 53],
  ['answers held back', 92],
  ['uneven delays', 69],
  ['slow server', 54],
  ['edits refused', 53],
  ['session ends at once', 87],
  ['uneven delays', 132],
  ['quick connection', 96],
  ['answers held back', 20],
  ['slow server', 24],
  ['connection lost', 3],
  ['connection lost', 102],
  ['connection lost', 117],
  ['socket lost', 340],
  ['socket lost, quick connection', 33],
  ['socket lost, quick connection', 38],
  ['socket lost, quick connection', 125],
  ['server started again', 76],
  ['plain', 1],
]

describe.runIf(RUNS === 0)('A person and another program change a file, at random', () => {
  test.each(SEEDS)('%s, seed %i', { timeout: 60_000 }, async (name, seed) => {
    expect(await fuzz(seed, PROFILES[name])).toEqual([])
  })
})
