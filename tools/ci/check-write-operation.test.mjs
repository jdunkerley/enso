import assert from 'node:assert/strict'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  checkDefinitions,
  checkWriteOperation,
  HELP,
  positionsOf,
} from './check-write-operation.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

const NO_LISTS = { required: [], alwaysNeedsWrite: [], saysWhetherItWrites: [], notComponents: {} }

const problemsOf = (source, lists = {}) =>
  checkDefinitions({ 'Lib/A.enso': source }, { ...NO_LISTS, ...lists })

const documented = (signature, body) => `type A
    ## ---
       icon: data_output
       ---
       Writes.

       ## Arguments
        - ${HELP}
    ${signature}
${body}
`

const WRAPPED = 'Context.Output.with_write_operation write_operation [path] <|'
const CHECK = '        Context.Output.check_enabled disabled_message="no"'

test('the standard library gives every writing component the option', () => {
  assert.deepEqual(checkWriteOperation(root), [])
})

test('a component that does it as the others do has no problem', () => {
  const source = documented(`save self path write_operation:Boolean=True = ${WRAPPED}`, CHECK)
  assert.deepEqual(problemsOf(source), [])
})

test('a public function that checks the context needs the option or a reason', () => {
  const source = documented('save self path =', CHECK)
  assert.match(problemsOf(source)[0], /Lib\/A\.enso#A\.save: checks the Output context/)
  assert.deepEqual(problemsOf(source, { notComponents: { 'Lib/A.enso#A.save': 'why' } }), [])
})

test('a private function, and a local in a module function, need none', () => {
  const source = `## ---
   private: true
   ---
helper path =
    Context.Output.check_enabled disabled_message="no"

other path =
    dry_run = Context.Output.is_enabled.not
    dry_run
`
  assert.deepEqual(
    problemsOf(source, { notComponents: { 'Lib/A.enso#.other': 'reads only' } }),
    [],
  )
})

test('the argument is the last one and True unless given', () => {
  for (const signature of [
    `save self write_operation:Boolean=True path="" = ${WRAPPED}`,
    `save self path write_operation:Boolean=False = ${WRAPPED}`,
  ]) {
    const problems = problemsOf(documented(signature, CHECK))
    assert.equal(problems.length, 1, signature)
    assert.match(problems[0], /must be the last argument/)
  }
})

test('the option runs through the one helper and is described as elsewhere', () => {
  const source = `type A
    ## Writes.
    save self path write_operation:Boolean=True = Context.Output.with_enabled <|
        path
`
  assert.deepEqual(
    problemsOf(source).map((problem) => problem.split(': ')[1]),
    [
      'must run through `Context.Output.with_write_operation`',
      'its help does not describe `write_operation` as the others do',
    ],
  )
})

test('a listed function that writes through another has the option', () => {
  const source = documented('save self path =', '        self.other path')
  assert.match(
    problemsOf(source, { required: ['Lib/A.enso#A.save'] })[0],
    /writes, and has no `write_operation` argument/,
  )
  assert.match(problemsOf(source, { required: ['Lib/A.enso#A.gone'] })[0], /not found/)
})

test('a function that always needs Write says so and has no option', () => {
  const lists = { alwaysNeedsWrite: ['Lib/A.enso#A.remove'] }
  const source = (help) => `type A
    ## ${help}
    remove self =
        Context.Output.check_enabled disabled_message="no"
`
  assert.deepEqual(problemsOf(source('It has no `write_operation` option.'), lists), [])
  assert.match(problemsOf(source('Removes.'), lists)[0], /its help must say/)
})

test('the positions count the arguments after the name, without self', () => {
  const source = `type A
    save self path (format : Text = "a b") write_operation:Boolean=True = path
    create name:Text write_operation:Boolean=True -> Nothing = name

Text.save self a b=[] (write_operation : Boolean = True) = a
`
  assert.deepEqual(positionsOf({ 'Lib/A.enso': source }), { create: [2], save: [3] })
})
