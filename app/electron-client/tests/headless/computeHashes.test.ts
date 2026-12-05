/** @file The checksum files `computeHashes` writes after packaging. */
import * as crypto from 'node:crypto'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import computeHashes, { checksumPath } from '../../tasks/computeHashes'

let dir: string

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'compute-hashes-'))
})

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

function sha256(content: string) {
  return crypto.createHash('sha256').update(content).digest('hex')
}

test('the checksum is named after the whole file name', () => {
  expect(checksumPath('dist/ide/enso-mac-arm64-2026.1.1.dmg')).toBe(
    'dist/ide/enso-mac-arm64-2026.1.1.dmg.sha256',
  )
})

test('a dmg and a zip of the same name each get their own checksum', async () => {
  const dmg = path.join(dir, 'enso-mac-arm64-2026.1.1.dmg')
  const zip = path.join(dir, 'enso-mac-arm64-2026.1.1.zip')
  const blockmap = `${zip}.blockmap`
  fs.writeFileSync(dmg, 'dmg')
  fs.writeFileSync(zip, 'zip')
  fs.writeFileSync(blockmap, 'blockmap')

  // electron-builder's order on the Mac: the dmg first, then the blockmap and the zip.
  await computeHashes({ artifactPaths: [dmg, blockmap, zip] })

  expect(fs.readFileSync(`${dmg}.sha256`, 'utf8')).toBe(sha256('dmg'))
  expect(fs.readFileSync(`${zip}.sha256`, 'utf8')).toBe(sha256('zip'))
  expect(fs.readFileSync(`${blockmap}.sha256`, 'utf8')).toBe(sha256('blockmap'))
})
