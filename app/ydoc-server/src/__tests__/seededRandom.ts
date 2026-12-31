/** @file Random numbers that are the same in every run. */
import { webcrypto } from 'node:crypto'

/** A generator of numbers from 0 up to 1 (mulberry32). */
export function seededRandom(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32
  }
}

let random = seededRandom(1)

/** Start the ids that Yjs and the AST draw over again, from this seed. */
export function seedCrypto(seed: number) {
  random = seededRandom(seed)
}

/**
 * Take the random numbers of `crypto` from {@link seedCrypto}. To be called before Yjs is imported,
 * which takes hold of the functions then: in `vi.hoisted`.
 */
export function installSeededCrypto() {
  const fill = (array: ArrayBufferView) => {
    const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength)
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(random() * 256)
    return array
  }
  const uuid = () => {
    const bytes = new Uint8Array(16)
    fill(bytes)
    bytes[6] = (bytes[6]! & 15) | 64
    bytes[8] = (bytes[8]! & 63) | 128
    const hex = Buffer.from(bytes).toString('hex')
    return [
      hex.slice(0, 8),
      hex.slice(8, 12),
      hex.slice(12, 16),
      hex.slice(16, 20),
      hex.slice(20),
    ].join('-')
  }
  Object.defineProperty(webcrypto, 'getRandomValues', { value: fill, configurable: true })
  Object.defineProperty(webcrypto, 'randomUUID', { value: uuid, configurable: true })
}
