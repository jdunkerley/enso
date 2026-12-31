import { expect, test } from 'vitest'
import { combineFileParts, splitFileContents } from '../ensoFile'

const cases = [
  `foo`,
  `foo


#### METADATA ####
[]
{}`,
  `a "#### METADATA ####"`,
  `a


#### METADATA ####


#### METADATA ####
[]
{}`,
  `a


#### METADATA #### notes
b = 1
`,
]

test.each(cases)('File split and combine roundtrip $#', (contents) => {
  const parts = splitFileContents(contents)
  const combined = combineFileParts(parts)
  expect(combined).toEqual(contents)
})

test('A comment that starts like the marker is code, with and without metadata', () => {
  const code = 'a\n\n\n#### METADATA #### notes\nb = 1\n'
  expect(splitFileContents(code)).toEqual({ code, idMapJson: null, metadataJson: null })
  expect(splitFileContents(`${code}\n\n\n#### METADATA ####\n[]\n{}`)).toEqual({
    code,
    idMapJson: '[]',
    metadataJson: '{}',
  })
})
