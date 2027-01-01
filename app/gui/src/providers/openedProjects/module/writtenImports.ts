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

interface ImportedName {
  name: Identifier
  path: ProjectPath
  /** The form of the import: it decides which of two things with the same path is meant. */
  kind: 'Module' | 'List'
}

/** What an import binds by name: nothing that can be listed for `import all`. */
function importedNames({ from, imported }: AbstractImport): ImportedName[] {
  switch (imported.kind) {
    case 'Module': {
      const name = imported.alias ?? lastName(from)
      return name ? [{ name, path: from, kind: 'Module' }] : []
    }
    case 'List':
      return imported.names.map((name) => ({ name, path: from.append(name), kind: 'List' }))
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

/** The entry with this path, where it is defined. */
function findDefined(db: SuggestionDb, path: ProjectPath): SuggestionEntry | undefined {
  // The entry of a project's own module, and what it defines, have `Main` in their paths.
  const inMain = path.withPath((path.path ? `Main.${path.path}` : 'Main') as QualifiedName)
  return db.getEntryByProjectPath(path) ?? db.getEntryByProjectPath(inMain)
}

/** The entry that the module (or type) at the path's parent exports. */
function findExported(db: SuggestionDb, path: ProjectPath): SuggestionEntry | undefined {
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
 * The entry that an import binds to a name. The same path may name two: `import Standard.Image.Matrix`
 * is the module, `from Standard.Image import Matrix` the type that the library exports.
 */
function findEntry(
  db: SuggestionDb,
  { path, kind }: { path: ProjectPath; kind: 'Module' | 'List' },
): SuggestionEntry | undefined {
  return kind === 'Module' ?
      (findDefined(db, path) ?? findExported(db, path))
    : (findExported(db, path) ?? findDefined(db, path))
}

/** Whether `module` is the module that defines `type` under its own name (`Maybe.Maybe`, Enso's usual layout). */
function isModuleOf(module: SuggestionEntry, type: SuggestionEntry): boolean {
  return (
    module.kind === SuggestionKind.Module &&
    type.kind === SuggestionKind.Type &&
    type.definedIn.equals(module.definedIn) &&
    lastName(module.definedIn) === type.name
  )
}

/**
 * Whether all that `code` asks of `name` is a constructor or method of the type: written for the module
 * of that name, it works with the type just as well, or only with it.
 */
function asksOnlyTheType(
  db: SuggestionDb,
  code: Iterable<Ast.Ast>,
  name: string,
  type: SuggestionEntry,
): boolean {
  let only = true
  const visit = (ast: Ast.Ast): boolean | Ast.Ast[] => {
    if (ast instanceof Ast.PropertyAccess) {
      if (!(ast.lhs instanceof Ast.Ident)) return ast.lhs ? [ast.lhs] : false
      if (ast.lhs.code() === name) {
        const member = type.definitionPath.append(ast.rhs.code() as Identifier)
        if (!db.getEntryByProjectPath(member)) only = false
      }
      return false
    }
    if (ast instanceof Ast.AutoscopedIdentifier) return false
    if (ast instanceof Ast.Ident && ast.code() === name) only = false
    return only
  }
  for (const ast of code) Ast.visitRecursive(ast, visit)
  return only
}

/** A name of pasted code that could not be imported, as it means something else in the module. */
export interface ImportLeftOut {
  name: string
  /** Set when the two are a type and the module that defines it, which have the same name. */
  sameNamed?: {
    needed: 'type' | 'module'
    /** The type's own name: `name` may be an alias. */
    typeName: string
    /** The module, as an import writes it. */
    module: string
  }
}

/** What to tell the user about the names that were not imported. */
export function leftOutMessage(leftOut: readonly ImportLeftOut[]): string {
  const others = leftOut.filter(({ sameNamed }) => !sameNamed).map(({ name }) => name)
  const messages = leftOut.flatMap(({ name, sameNamed }) => {
    if (!sameNamed) return []
    const { needed, typeName, module } = sameNamed
    return needed === 'type' ?
        `The pasted code needs the type ${name}, but this project imports the module ${name}. ` +
          `Write ${name}.${typeName} in the pasted code.`
      : `The pasted code needs the module ${name}, but in this project ${name} is the type. ` +
          `Add “import ${module} as ${name}_Module”, and write ${name}_Module in the pasted code.`
  })
  if (others.length > 0)
    messages.push(
      `Not imported, because this project uses the name for something else: ${others.join(', ')}`,
    )
  return messages.join(' ')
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
  const imported =
    read.imported.kind === 'All' ?
      [{ path: read.from, kind: 'Module' as const }]
    : importedNames(read)
  return imported.every((one) => findEntry(db, one)?.isPrivate === false)
}

/**
 * Add the imports written in `lines` to a module, those that it lacks. One is there already also when
 * something else brings the same entity in by the same name, such as `from Standard.Base import all`. A
 * name that means something else in the module is left out: importing it would change what the rest of
 * the module means by it.
 *
 * A type and the module that defines it are two things, though they share a name: after
 * `import X.Maybe`, `Maybe` is the module, and `Maybe.Some` is an error. Only code written for the
 * module that asks it for nothing but the type's members is served by the type.
 * @param code - The code that the imports came with.
 * @returns the names left out.
 */
export function addWrittenImports(
  scope: Ast.MutableBodyBlock,
  lines: Iterable<string>,
  db: SuggestionDb,
  projectNames: ProjectNameStore,
  code: readonly Ast.Ast[] = [],
): ImportLeftOut[] {
  const existing = [...analyzeImports(scope, projectNames)]
  const defined = boundNames(scope, [])
  const leftOut = new Map<string, ImportLeftOut>()

  /** What the module means by a name it imports: its own imports of the name go before any `import all`. */
  function importedAs(
    name: Identifier,
  ): { path?: ProjectPath; entry?: SuggestionEntry | undefined }[] {
    const named = existing
      .flatMap(importedNames)
      .filter((bound) => bound.name === name)
      .map((bound) => ({ path: bound.path, entry: findEntry(db, bound) }))
    if (named.length > 0) return named
    return existing.flatMap(({ from, imported }) => {
      if (imported.kind !== 'All' || imported.except.includes(name)) return []
      return [...db.conflictingNames.lookup(name)].flatMap((id) => {
        const entry = db.get(id)
        return entry && isImportable(entry) && isExportedFrom(entry, from) ? [{ entry }] : []
      })
    })
  }

  function stateOf(needed: ImportedName): 'present' | 'missing' | ImportLeftOut {
    const { name, path } = needed
    // A type of the module itself goes before all imports.
    if (/^[A-Z]/.test(name) && defined.has(name)) return { name }
    const entry = findEntry(db, needed)
    const there = importedAs(name)
    for (const found of there) {
      if (
        entry && found.entry ?
          entry.definitionPath.equals(found.entry.definitionPath)
        : found.path?.equals(path)
      )
        return 'present'
    }
    for (const { entry: found } of there) {
      if (!entry || !found) continue
      const needsType = isModuleOf(found, entry)
      if (!needsType && !isModuleOf(entry, found)) continue
      if (!needsType && asksOnlyTheType(db, code, name, found)) return 'present'
      const [module, type] = needsType ? [found, entry] : [entry, found]
      return {
        name,
        sameNamed: {
          needed: needsType ? 'type' : 'module',
          typeName: type.name,
          module: projectNames.printProjectPath(module.definedIn.normalized()),
        },
      }
    }
    return there.length > 0 || defined.has(name) ? { name } : 'missing'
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
    const names = importedNames(read).flatMap((needed) => {
      const state = stateOf(needed)
      if (typeof state === 'object') leftOut.set(needed.name, state)
      return state === 'missing' ? [needed.name] : []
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
  return [...leftOut.values()]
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
