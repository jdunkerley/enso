/**
 * @file Import lines that come with code from elsewhere (an example of the help panel, pasted): which
 * of them the project can have, and which it lacks.
 */
import {
  analyzeImports,
  boundNames,
  newImportsLocation,
  recognizeImport,
  type AbstractImport,
} from '$/providers/openedProjects/module/imports'
import type { ProjectNameStore } from '$/providers/openedProjects/projectNames'
import type { SuggestionDb } from '$/providers/openedProjects/suggestionDatabase'
import {
  SuggestionKind,
  type SuggestionEntry,
} from '$/providers/openedProjects/suggestionDatabase/entry'
import { Ast } from '@/util/ast'
import type { Identifier } from '@/util/ast/abstract'
import type { ProjectPath } from '@/util/projectPath'
import { normalizeQualifiedName, qnLastSegment, type QualifiedName } from '@/util/qualifiedName'

/** Read one import from its code; `undefined` if it is anything else. */
function readImport(line: string, projectNames: ProjectNameStore): AbstractImport | undefined {
  const statement = Ast.parseModuleStatement(line)
  const read = statement instanceof Ast.Import ? recognizeImport(statement) : undefined
  const from = read && projectNames.parseProjectPath(normalizeQualifiedName(read.from))
  if (!read || !from?.ok) return undefined
  if (read.imported.kind === 'List' && read.imported.names.length === 0) return undefined
  return { from: from.value, imported: read.imported }
}

/** The name that an import of a path, without an alias, binds. */
function lastName({ path, project }: ProjectPath): Identifier | undefined {
  const last = path ?? project
  return last && (qnLastSegment(last) as Identifier)
}

/** What an import binds by name: nothing that can be listed for `import all`. */
function importedNames({ from, imported }: AbstractImport) {
  switch (imported.kind) {
    case 'Module': {
      const name = imported.alias ?? lastName(from)
      return name ? [{ name, path: from }] : []
    }
    case 'List':
      return imported.names.map((name) => ({ name, path: from.append(name) }))
    case 'All':
      return []
  }
}

/** Whether `from module import all` brings the entry in, as far as the database says. */
function isExportedFrom(entry: SuggestionEntry, module: ProjectPath): boolean {
  const from = module.normalized()
  const reexportedIn = 'reexportedIn' in entry ? entry.reexportedIn : undefined
  if (reexportedIn?.normalized().equals(from)) return true
  return entry.kind !== SuggestionKind.Module && entry.definedIn.normalized().equals(from)
}

/** What can be imported by name: not the methods and constructors of a type. */
function isImportable(entry: SuggestionEntry): boolean {
  switch (entry.kind) {
    case SuggestionKind.Module:
    case SuggestionKind.Type:
      return true
    case SuggestionKind.Method:
      return entry.memberOf.equals(entry.definedIn)
    default:
      return false
  }
}

/** The entry that `path` names, where it is defined or where it is exported again. */
function findEntry(db: SuggestionDb, path: ProjectPath): SuggestionEntry | undefined {
  // The entry of a project's own module, and what it defines, have `Main` in their paths.
  const inMain = path.withPath((path.path ? `Main.${path.path}` : 'Main') as QualifiedName)
  const defined = db.getEntryByProjectPath(path) ?? db.getEntryByProjectPath(inMain)
  if (defined) return defined
  const split = path.splitAtName()
  if (!split) return undefined
  const [parent, name] = split
  for (const id of db.conflictingNames.lookup(name)) {
    const entry = db.get(id)
    if (entry && isImportable(entry) && isExportedFrom(entry, parent)) return entry
  }
  return undefined
}

/**
 * Whether two entries serve the same code. A type and the module that defines it under its own name
 * (`Maybe.Maybe`, Enso's usual layout) do: `Maybe.Some` is written the same for both.
 */
function isSame(a: SuggestionEntry, b: SuggestionEntry): boolean {
  const defines = (module: SuggestionEntry, type: SuggestionEntry) =>
    module.kind === SuggestionKind.Module &&
    type.kind === SuggestionKind.Type &&
    type.definedIn.equals(module.definedIn) &&
    lastName(module.definedIn) === type.name
  return a.definitionPath.equals(b.definitionPath) || defines(a, b) || defines(b, a)
}

/**
 * Whether all that the import line names is known, and none of it is private. A private entity of a
 * library whose catalogue was read only is not in the database, as if it did not exist: such an import
 * would break the whole module.
 */
export function canAddImport(
  db: SuggestionDb,
  projectNames: ProjectNameStore,
  line: string,
): boolean {
  const read = readImport(line, projectNames)
  if (!read) return false
  const paths =
    read.imported.kind === 'List' ? importedNames(read).map(({ path }) => path) : [read.from]
  return paths.every((path) => findEntry(db, path)?.isPrivate === false)
}

/**
 * Add the imports written in `lines` to a module, those that it lacks. One is there already also when
 * something else brings the same entity in by the same name, such as `from Standard.Base import all`. A
 * name that means something else in the module is left out: importing it would make it ambiguous.
 * @returns the names left out.
 */
export function addWrittenImports(
  scope: Ast.MutableBodyBlock,
  lines: Iterable<string>,
  db: SuggestionDb,
  projectNames: ProjectNameStore,
): Set<string> {
  const existing = [...analyzeImports(scope, projectNames)]
  const clashes = new Set<string>()

  function stateOf(name: Identifier, path: ProjectPath): 'present' | 'clashes' | 'missing' {
    const entry = findEntry(db, path)
    let isTaken = boundNames(scope, existing).has(name)
    for (const other of existing) {
      if (other.imported.kind !== 'All') {
        for (const bound of importedNames(other)) {
          if (bound.name !== name) continue
          if (bound.path.equals(path)) return 'present'
          const found = entry && findEntry(db, bound.path)
          if (found && isSame(found, entry)) return 'present'
        }
      } else if (!other.imported.except.includes(name)) {
        if (path.splitAtName()?.[1] === name && path.splitAtName()![0].equals(other.from))
          return 'present'
        for (const id of db.conflictingNames.lookup(name)) {
          const exported = db.get(id)
          if (!exported || !isImportable(exported) || !isExportedFrom(exported, other.from))
            continue
          if (entry && isSame(exported, entry)) return 'present'
          isTaken = true
        }
      }
    }
    return isTaken ? 'clashes' : 'missing'
  }

  /** The part of the import that is to be added. */
  function missingPart(read: AbstractImport): AbstractImport | undefined {
    const { from, imported } = read
    if (imported.kind === 'All') {
      const isThere = existing.some(
        (other) =>
          other.imported.kind === 'All' &&
          other.from.equals(from) &&
          other.imported.except.every((name) => imported.except.includes(name)),
      )
      return isThere ? undefined : read
    }
    const names = importedNames(read).flatMap(({ name, path }) => {
      const state = stateOf(name, path)
      if (state === 'clashes') clashes.add(name)
      return state === 'missing' ? [name] : []
    })
    if (names.length === 0) return undefined
    return imported.kind === 'List' ? { from, imported: { kind: 'List', names } } : read
  }

  for (const line of lines) {
    const read = readImport(line, projectNames)
    const missing = read && missingPart(read)
    if (!missing) continue
    const statement = Ast.parseModuleStatement(importCode(missing, projectNames), scope.module)
    if (!statement) continue
    scope.insert(newImportsLocation(scope), statement)
    existing.push(missing)
  }
  return clashes
}

function importCode({ from, imported }: AbstractImport, projectNames: ProjectNameStore): string {
  const path = projectNames.printProjectPath(from)
  switch (imported.kind) {
    case 'Module':
      return imported.alias ? `import ${path} as ${imported.alias}` : `import ${path}`
    case 'List':
      return `from ${path} import ${imported.names.join(', ')}`
    case 'All': {
      const hiding = imported.except.length > 0 ? ` hiding ${imported.except.join(', ')}` : ''
      return `from ${path} import all${hiding}`
    }
  }
}
