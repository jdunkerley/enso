#!/usr/bin/env node
// The components that write take `write_operation` (`Context.Output.with_write_operation`), and this
// checks that they all do, in the same way. `check-write-operation.test.mjs` runs it on the
// repository, in the Workflow Lint check:
//
//     node tools/ci/check-write-operation.mjs [repo-root]

import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const STDLIB = 'distribution/lib/Standard'

/**
 * Where the MCP write guard reads the positions `write_operation` has: by function name, the
 * numbers of the positional argument, not counting `self`, that would set it.
 */
export const POSITIONS_FILE = 'app/gui/src/project-view/mcp/writeOperationPositions.json'

/** Libraries that only test. */
const SKIPPED_LIBRARIES = new Set(['Test', 'Database_Test_Suite', 'Examples'])

const DB_LIBRARIES = {
  Connection: 'Database/Connection/Connection.enso',
  SQLite_Connection: 'SQLite/SQLite_Connection.enso',
  DuckDB_Connection: 'DuckDB/DuckDB_Connection.enso',
  Postgres_Connection: 'Postgres/Postgres_Connection.enso',
  SQLServer_Connection: 'Microsoft/SQLServer_Connection.enso',
  Redshift_Connection: 'AWS/Database/Redshift/Redshift_Connection.enso',
  Snowflake_Connection: 'Snowflake/Snowflake_Connection.enso',
}

const methods = (file, type, names) => names.map((name) => `${file}#${type}.${name}`)

const FILE_OPERATIONS = ['copy_to', 'move_to', 'delete', 'delete_if_exists', 'create_directory']

/**
 * The functions that must have the option, most of which do not check the context themselves.
 * A new component that writes belongs here.
 */
export const REQUIRED = [
  'Table/Table.enso#Table.write',
  'Base/System/File/Write_Extensions.enso#Text.write',
  'Base/System/File/Write_Extensions.enso#Vector.write_bytes',
  'Base/Network/HTTP/Response.enso#Response.write',
  'Base/Network/HTTP/Response_Body.enso#Response_Body.write',
  'XML/XML.enso#XML_Document.write',
  'XML/XML.enso#XML_Element.write',
  'Image/Image.enso#Image.write',
  'Microsoft/OneDrive.enso#OneDrive.write',
  'Microsoft/OneDrive.enso#OneDrive_File.copy_to',
  'Base/Data.enso#.download',
  'Base/Data.enso#.post',
  'Base/Network/Extensions.enso#URI.post',
  'Generic_JDBC/Generic_JDBC_Connection.enso#Generic_JDBC_Connection.execute',
  'AWS/AWS.enso#AWS.signed_post',
  'AWS/S3/S3.enso#.put_object',
  'Database/DB_Table.enso#DB_Table.save_as_data_link',
  'Database/Extensions/Upload_Table.enso#Table.select_into_database_table',
  'Database/Extensions/Upload_Table.enso#Table.update_rows',
  'Database/Extensions/Upload_Table.enso#Table.delete_rows',
  'Base/Enso_Cloud/Enso_Secret.enso#Enso_Secret.create',
  ...methods('Base/System/File.enso', 'File', FILE_OPERATIONS),
  ...methods('AWS/S3/S3_File.enso', 'S3_File', FILE_OPERATIONS),
  ...methods('Base/Enso_Cloud/Enso_File.enso', 'Enso_File', [
    ...FILE_OPERATIONS,
    'set_description',
    'add_label',
    'remove_label',
    'set_labels',
    'create_label',
  ]),
  ...Object.entries(DB_LIBRARIES).flatMap(([type, file]) =>
    methods(file, type, ['create_table', 'drop_table', 'truncate_table', 'execute']),
  ),
  ...['Connection', 'Postgres_Connection', 'SQLServer_Connection', 'Redshift_Connection']
    .concat('Snowflake_Connection')
    .flatMap((type) => methods(DB_LIBRARIES[type], type, ['save_as_data_link'])),
  ...['DuckDB_Connection', 'Postgres_Connection', 'Redshift_Connection', 'Snowflake_Connection', 'SQLServer_Connection']
    .flatMap((type) => methods(DB_LIBRARIES[type], type, ['bulk_load'])),
  ...methods(DB_LIBRARIES.SQLServer_Connection, 'SQLServer_Connection', ['create_index']),
  ...methods(DB_LIBRARIES.DuckDB_Connection, 'DuckDB_Connection', [
    'read_file',
    'read_spatial_file',
    'create_index',
    'create_spatial_index',
    'write_file',
    'write_spatial_file',
    'write_database',
  ]),
  ...methods(DB_LIBRARIES.Snowflake_Connection, 'Snowflake_Connection', [
    'get_from_stage',
    'put_to_stage',
    'remove_from_stage',
    'copy_into_table',
  ]),
]

/** Functions that always need the Write button, which their help says. */
export const ALWAYS_NEEDS_WRITE = [
  'Base/Enso_Cloud/Enso_Secret.enso#Enso_Secret.delete',
  'Base/Enso_Cloud/Enso_Secret.enso#Enso_Secret.update_value',
  'Snowflake/Connection/Key_Pair_Credentials.enso#Key_Pair_Credentials.generate_key_pair',
  'Base/Network/Email.enso#Email.send',
  'Base/Network/Email.enso#Email.send_message',
]

/**
 * Functions whose `write_operation` says whether they write at all: `False` is for one that only
 * reads, and enables nothing.
 */
const SAYS_WHETHER_IT_WRITES = [
  'Base/System/Process.enso#.run',
  'Base/Network/HTTP.enso#HTTP.post',
  'Base/Network/HTTP.enso#HTTP.request',
  ...Object.entries(DB_LIBRARIES).flatMap(([type, file]) =>
    methods(file, type, ['execute_query', 'execute_update']),
  ),
]

/** Public functions that check the context and are no components, with why. */
export const NOT_COMPONENTS = {
  'Base/System/File.enso#File.with_output_stream': 'takes a function that writes',
  'Base/System/File.enso#File.create_dry_run_file': 'makes the file of a dry run',
  'Base/Enso_Cloud/Enso_File.enso#Enso_File.with_output_stream': 'takes a function that writes',
  'AWS/S3/S3_File.enso#S3_File.with_output_stream': 'takes a function that writes',
}

const CHECKS_CONTEXT = /Output\.(check_enabled|is_enabled|if_enabled)|write_handling_dry_run/

/** The help of the option says this, whatever else it says about the function. */
export const HELP =
  '`write_operation`: if `True` (the default), this happens only while writing is enabled: ' +
  'press the Write button ▶. If `False`, it also runs while writing is disabled, for real, each ' +
  'time the component runs, and writes what its input is while you are designing. An input that ' +
  'was limited for that (a dry run of a write, or rows read with `..In_Design_Mode`) is written ' +
  'as it is, and not whole, though a dry run that can be told from the input is refused.'

const oneLine = (text) => text.replace(/\s+/g, ' ')

/** The index of the ` =` that ends a signature, or -1. */
function bodyStart(line) {
  let depth = 0
  let quote = null
  for (let i = 0; i < line.length; i++) {
    const c = line[i]
    if (quote) {
      if (c === quote) quote = null
    } else if (c === '"' || c === "'") quote = c
    else if ('([{'.includes(c)) depth++
    else if (')]}'.includes(c)) depth--
    else if (
      depth === 0 &&
      c === '=' &&
      line[i - 1] === ' ' &&
      (i + 1 === line.length || line[i + 1] === ' ')
    )
      return i
  }
  return -1
}

const DEFINITION =
  /^( {4})?(private )?(?:([A-Z][A-Za-z0-9_]*)\.)?([a-z_][A-Za-z0-9_]*)(?=\s|$)(?! *:(?:\s|$))/

const indentOf = (line) => line.length - line.trimStart().length

/** The functions of one source file. */
export function definitions(file, source) {
  const lines = source.replace(/\r/g, '').split('\n')
  const modulePrivate = lines.slice(0, 40).some((line) => line === 'private')
  const result = []
  let type = ''
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const typeLine = /^type ([A-Za-z0-9_]+)/.exec(line)
    if (typeLine) type = typeLine[1]
    else if (/^\S/.test(line) && !line.startsWith('#') && !line.startsWith('@')) type = ''
    // An indented line is a method only within a type; in a function it is part of its body.
    const match = line.startsWith(' ') && !type ? null : DEFINITION.exec(line)
    const end = match ? bodyStart(line) : -1
    if (!match || end < 0 || ['import', 'from', 'polyglot', 'type', 'if'].includes(match[4]))
      continue
    const indent = match[1] ? 4 : 0
    const owner = match[3] ?? (indent ? type : '')
    // The docstring is above the annotations and the type signature.
    let j = i - 1
    while (j >= 0 && (!lines[j].trim() || /^ *@| : /.test(lines[j]))) j--
    const docEnd = j + 1
    while (j >= 0 && indentOf(lines[j]) > indent) j--
    // Blank lines of a docstring have no indent.
    while (j > 0 && !lines[j].trim()) {
      j--
      while (j >= 0 && indentOf(lines[j]) > indent) j--
    }
    const doc = lines[j]?.startsWith(' '.repeat(indent) + '##') ? lines.slice(j, docEnd) : []
    const body = [line.slice(end + 1)]
    for (let k = i + 1; k < lines.length; k++) {
      if (lines[k].trim() && indentOf(lines[k]) <= indent) break
      body.push(lines[k])
    }
    result.push({
      id: `${file}#${owner}.${match[4]}`,
      head: line.slice(0, end).trimEnd(),
      body: body.join('\n'),
      doc: doc.join('\n'),
      isPrivate: modulePrivate || Boolean(match[2]) || doc.join('\n').includes('private: true'),
    })
  }
  return result
}

/** Whether `write_operation` is the last argument, a Boolean that is `True` unless given. */
function isLastAndTrue(head) {
  return /(write_operation:Boolean=True|\(write_operation *: *Boolean *= *True\))( +->.*)?$/.test(
    head,
  )
}

/** What is wrong with the functions of `sources`, a map from a file to its text. */
export function checkDefinitions(sources, lists = {}) {
  const {
    required = REQUIRED,
    alwaysNeedsWrite = ALWAYS_NEEDS_WRITE,
    saysWhetherItWrites = SAYS_WHETHER_IT_WRITES,
    notComponents = NOT_COMPONENTS,
  } = lists
  const problems = []
  const found = new Map()
  for (const [file, source] of Object.entries(sources)) {
    for (const definition of definitions(file, source)) {
      const known = found.get(definition.id) ?? []
      found.set(definition.id, [...known, definition])
    }
  }
  for (const id of required) {
    const all = found.get(id)
    if (!all) problems.push(`${id}: not found, though it is listed as taking \`write_operation\``)
    else if (!all.every((d) => d.head.includes('write_operation')))
      problems.push(`${id}: writes, and has no \`write_operation\` argument`)
  }
  for (const id of alwaysNeedsWrite) {
    const all = found.get(id)
    if (!all) problems.push(`${id}: not found, though it is listed as always needing Write`)
    else if (all.some((d) => d.head.includes('write_operation')))
      problems.push(`${id}: is listed as always needing Write, and has \`write_operation\``)
    else if (!all.every((d) => oneLine(d.doc).includes('no `write_operation` option')))
      problems.push(`${id}: its help must say that it has no \`write_operation\` option`)
  }
  for (const [id, all] of found) {
    for (const d of all) {
      if (d.head.includes('write_operation')) {
        if (saysWhetherItWrites.includes(id)) continue
        // Internal functions pass the argument on.
        if (d.isPrivate && !required.includes(id)) continue
        if (!isLastAndTrue(d.head))
          problems.push(`${id}: \`write_operation:Boolean=True\` must be the last argument`)
        if (!(d.head + d.body).includes('with_write_operation write_operation'))
          problems.push(`${id}: must run through \`Context.Output.with_write_operation\``)
        if (!oneLine(d.doc).includes(HELP))
          problems.push(`${id}: its help does not describe \`write_operation\` as the others do`)
      } else if (
        !d.isPrivate &&
        CHECKS_CONTEXT.test(d.body) &&
        !d.body.includes('with_write_operation') &&
        !alwaysNeedsWrite.includes(id) &&
        !(id in notComponents)
      ) {
        problems.push(
          `${id}: checks the Output context and has no \`write_operation\` argument ` +
            '(add it, or say in tools/ci/check-write-operation.mjs why it has none)',
        )
      }
    }
  }
  return problems
}

/** The standard library's sources, by `Library/path.enso`. */
export function readSources(root) {
  const sources = {}
  const libraries = path.join(root, STDLIB)
  for (const library of readdirSync(libraries)) {
    if (SKIPPED_LIBRARIES.has(library)) continue
    const src = path.join(libraries, library, '0.0.0-dev/src')
    let files
    try {
      files = readdirSync(src, { recursive: true })
    } catch {
      continue
    }
    for (const file of files) {
      if (!file.endsWith('.enso')) continue
      const name = `${library}/${file.replaceAll('\\', '/')}`
      sources[name] = readFileSync(path.join(src, file), 'utf8')
    }
  }
  return sources
}

/** The arguments of a signature after the function's name, without `self` and the return type. */
function parameters(head) {
  const words = []
  let depth = 0
  let quote = null
  let word = ''
  for (const c of head.trim()) {
    if (quote) {
      if (c === quote) quote = null
    } else if (c === '"' || c === "'") quote = c
    else if ('([{'.includes(c)) depth++
    else if (')]}'.includes(c)) depth--
    if (c === ' ' && depth === 0 && !quote) {
      if (word) words.push(word)
      word = ''
    } else word += c
  }
  if (word) words.push(word)
  const end = words.indexOf('->')
  const named = words.slice(0, end < 0 ? words.length : end)
  // `private name self a b` has two words before its arguments.
  return named.slice(named[0] === 'private' ? 2 : 1).filter((word) => word !== 'self')
}

/** The positions of `write_operation` in the functions of `sources`, by name. */
export function positionsOf(sources) {
  const positions = new Map()
  for (const [file, source] of Object.entries(sources)) {
    for (const definition of definitions(file, source)) {
      const name = definition.id.slice(definition.id.lastIndexOf('.') + 1)
      const index = parameters(definition.head).findIndex((p) =>
        /^\(?write_operation/.test(p),
      )
      // The helper is refused by its name.
      if (index < 0 || name === 'with_write_operation') continue
      positions.set(name, (positions.get(name) ?? new Set()).add(index + 1))
    }
  }
  return Object.fromEntries(
    [...positions.keys()].sort().map((name) => [name, [...positions.get(name)].sort((a, b) => a - b)]),
  )
}

const positionsText = (positions) => `${JSON.stringify(positions, null, 2)}${'\x0a'}`

export function checkWriteOperation(root) {
  const sources = readSources(root)
  const problems = checkDefinitions(sources)
  // Compared as data: Prettier decides how the file is laid out.
  const recorded = JSON.stringify(
    JSON.parse(readFileSync(path.join(root, POSITIONS_FILE), 'utf8')),
  )
  if (recorded !== JSON.stringify(positionsOf(sources)))
    problems.push(
      `${POSITIONS_FILE}: does not match the library; ` +
        'regenerate it with `node tools/ci/check-write-operation.mjs --write`',
    )
  return problems
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const write = process.argv.includes('--write')
  const root = path.resolve(process.argv.slice(2).find((arg) => arg !== '--write') ?? '.')
  if (write)
    writeFileSync(path.join(root, POSITIONS_FILE), positionsText(positionsOf(readSources(root))))
  const problems = checkWriteOperation(root)
  for (const problem of problems) console.error(problem)
  if (problems.length) process.exit(1)
}
