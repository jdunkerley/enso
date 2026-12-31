import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { describe, expect, test } from 'vitest'
import { allowForRealIo } from '../../__tests__/timeBudget.js'
import { readPackageJvmMode, readPackageLabels, writePackageLabels } from '../packageYaml.js'
import { withTempDirectory } from './testUtils.js'

allowForRealIo()

const PACKAGE = '# A comment\nname: Example\nnamespace: local\nversion: 0.0.1\n'

async function project(dir: string, content = PACKAGE) {
  await fs.writeFile(path.join(dir, 'package.yaml'), content)
  return dir
}

describe('package.yaml labels', () => {
  test('a package without labels has none', () =>
    withTempDirectory(async (dir) => {
      expect(await readPackageLabels(await project(dir))).toEqual([])
    }))

  test('writing labels keeps the other keys, their order and comments', () =>
    withTempDirectory(async (dir) => {
      await writePackageLabels(await project(dir), ['b', 'a'])
      const text = await fs.readFile(path.join(dir, 'package.yaml'), 'utf8')
      expect(text).toBe(`${PACKAGE}labels:\n  - b\n  - a\n`)
      expect(await readPackageLabels(dir)).toEqual(['b', 'a'])
    }))

  test('an empty list removes the key', () =>
    withTempDirectory(async (dir) => {
      await writePackageLabels(await project(dir), ['a'])
      await writePackageLabels(dir, [])
      expect(await fs.readFile(path.join(dir, 'package.yaml'), 'utf8')).toBe(PACKAGE)
    }))

  test('non-string labels are ignored on read', () =>
    withTempDirectory(async (dir) => {
      await project(dir, `${PACKAGE}labels:\n  - a\n  - 3\n`)
      expect(await readPackageLabels(dir)).toEqual(['a'])
    }))

  test('writing to a missing package.yaml throws', () =>
    withTempDirectory(async (dir) => {
      await expect(writePackageLabels(dir, ['a'])).rejects.toThrow()
    }))

  test('a package.yaml with a syntax error is not rewritten', () =>
    withTempDirectory(async (dir) => {
      const broken = 'name: Example\nlist: [unclosed\n'
      await project(dir, broken)
      await expect(writePackageLabels(dir, ['a'])).rejects.toThrow(/package\.yaml/)
      expect(await fs.readFile(path.join(dir, 'package.yaml'), 'utf8')).toBe(broken)
      expect((await fs.readdir(dir)).filter((name) => name.includes('.tmp-'))).toEqual([])
    }))
})

describe('readPackageJvmMode', () => {
  test.each([
    ['jvm: true\n', true],
    ['jvm: false\n', false],
    ['', undefined],
    ['jvm: "yes"\n', undefined],
    ['jvm: [\n', undefined],
  ])('%j gives %s', (yamlText, expected) =>
    withTempDirectory(async (dir) => {
      await project(dir, `name: P\n${yamlText}`)
      expect(await readPackageJvmMode(dir)).toBe(expected)
    }),
  )

  test('a missing package.yaml gives undefined', () =>
    withTempDirectory(async (dir) => {
      expect(await readPackageJvmMode(dir)).toBeUndefined()
    }))
})
