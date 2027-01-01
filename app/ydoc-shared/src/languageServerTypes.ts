import * as encoding from 'lib0/encoding'
import type {
  SuggestionsDatabaseEntry,
  SuggestionsDatabaseUpdate,
} from './languageServerTypes/suggestions'
import type { ExternalId, Uuid } from './yjsModel'

export type { Uuid }

/** Version checksum of a text file - Sha3_224 */
declare const brandChecksum: unique symbol
export type Checksum = string & { [brandChecksum]: never }
declare const brandContextId: unique symbol
export type ContextId = Uuid & { [brandContextId]: never }
export type ExpressionId = ExternalId
declare const brandUtcDateTime: unique symbol
export type UTCDateTime = string & { [brandUtcDateTime]: never }

export type ContentRoot =
  | { type: 'Project'; id: Uuid }
  | { type: 'FileSystemRoot'; id: Uuid; path: string }
  | { type: 'Home'; id: Uuid }
  | { type: 'Library'; id: Uuid; namespace: string; name: string; version: string }
  | { type: 'Custom'; id: Uuid }

/** A path is a representation of a path relative to a specified content root. */
export interface Path {
  /**  Path's root id. */
  rootId: Uuid
  /** Path's segments. */
  segments: readonly string[]
}

export interface FileEdit {
  path: Path
  edits: TextEdit[]
  oldVersion: Checksum
  newVersion: Checksum
}

export interface FileContents<T> {
  contents: T
}

export type TextFileContents = FileContents<string>

export interface DirectoryTree {
  path: Path
  name: string
  files: FileSystemObject[]
  directories: DirectoryTree[]
}

export interface FileAttributes {
  creationTime: UTCDateTime
  lastAccessTime: UTCDateTime
  lastModifiedTime: UTCDateTime
  kind: FileSystemObject
  byteSize: number
}

export interface TextEdit {
  range: TextRange
  text: string
}

export interface TextRange {
  start: Position
  end: Position
}

export interface Position {
  line: number
  character: number
}

interface IdMapSpan {
  index: { value: number }
  size: { value: number }
}

export type IdMapTuple = [IdMapSpan, string]

export type IdMapTriple = [number, number, string]

export type RegisterOptions = { path: Path } | { contextId: ContextId } | object

export interface CapabilityRegistration {
  method: string
  register_options: RegisterOptions
}

export type FileEventKind = 'Added' | 'Removed' | 'Modified'

export interface MethodCall {
  /** The method pointer of a call. */
  methodPointer: LSMethodPointer

  /** Indexes of arguments that have not been applied to this method. */
  notAppliedArguments: number[]
}

export type ExpressionUpdatePayload = Value | DataflowError | Panic | Pending | Stopped

/** Indicates that the expression was computed to a value. */
export interface Value {
  type: 'Value'
  /** Information about attached warnings. */
  warnings?: Warnings

  /** The schema of returned function value. */
  functionSchema?: FunctionSchema
}

/** Indicates that the expression was computed to an error. */
export interface DataflowError {
  type: 'DataflowError'
  /** The list of expressions leading to the root error. */
  trace: ExpressionId[]
}

/** Indicates that the expression failed with the runtime exception. */
export interface Panic {
  type: 'Panic'
  /** The error message. */
  message: string

  /** The stack trace. */
  trace: ExpressionId[]
}

/**
 * Indicates the expression is currently being computed. Optionally it
 * provides description and percentage (`0.0-1.0`) of completeness.
 */
export interface Pending {
  type: 'Pending'
  /** Optional message describing current operation. */
  message?: string
  /** Optional amount of already done work as a number between `0.0` to `1.0`. */
  progress?: number
}

/**
 * Indicates that the execution that was to compute the expression was stopped. It has no value, and
 * nothing computes it until an execution is asked for: then it is `Pending` again.
 */
export interface Stopped {
  type: 'Stopped'
  /** Whether it was being computed; `false` if it only waited for its turn. */
  wasRunning: boolean
  /**
   * Whether the stopped computation has written something: `false` if nothing was written or all of
   * it was undone, `true` if something stays, `null` if the engine cannot tell. Always `false` if it
   * only waited. In an execution that may not write (`writes` of `executionStarted`) it is not
   * `false` for an expression that gives itself the permission.
   */
  written: boolean | null
  /**
   * Whether the expression is one that writes: it has asked for the permission to, granted or not, or
   * has given it to itself, in the stopped execution or when it was last computed. Always `true` if
   * `written` is not `false`. But `false` is no promise that nothing was written: an expression that
   * was never computed is not known to write, nor is one that calls a Java or Python library which
   * writes.
   */
  canWrite: boolean
}

/** Information about warnings associated with the value. */
export interface Warnings {
  /** The number of attached warnings. */
  count: number
  /**
   * Textual representation of the first (oldest) attached warning. All of them
   * are obtained by attaching an appropriate visualization to the value.
   */
  value?: string
  /** Whether the engine's limit of warnings is reached: there may be more. */
  reachedMaxCount?: boolean
}

/**
 * Contains a method pointer with information on the partially applied argument
 * positions.
 */
export interface FunctionSchema {
  /** The method pointer of this function. */
  methodPointer: LSMethodPointer
  /** Indexes of arguments that have not been applied to this function. */
  notAppliedArguments: number[]
}

export interface LSMethodPointer {
  /** The fully qualified module name. */
  module: string
  /** The type on which the method is defined. */
  definedOnType: string
  /** The method name. */
  name: string
}

/** Whether one {@link LSMethodPointer} deeply equals another. */
export function methodPointerEquals(
  left: LSMethodPointer | undefined,
  right: LSMethodPointer,
): boolean {
  return (
    !!left &&
    left.module === right.module &&
    left.definedOnType === right.definedOnType &&
    left.name === right.name
  )
}

export interface ProfilingInfo {
  ExecutionTime: ExecutionTime
}

export interface ExecutionTime {
  /** The time elapsed during the expression's evaluation, in nanoseconds */
  nanoTime: number
}

export interface ExpressionUpdate {
  /** The id of updated expression. */
  expressionId: ExpressionId
  /** The updated type of the expression. */
  type: string[]
  /** The list of types this expression can be converted to. */
  hiddenType: string[]
  /** The updated method call info. */
  methodCall?: MethodCall
  /** Profiling information about the expression. */
  profilingInfo: ProfilingInfo[]
  /** Wether or not the expression's value came from the cache. */
  fromCache: boolean
  /** An extra information about the computed value. */
  payload: ExpressionUpdatePayload
}

export interface StackTraceElement {
  functionName: string
  path?: Path
  location?: TextRange
}

export type DiagnosticType = 'Error' | 'Warning'

export interface Diagnostic {
  /** The type of diagnostic message. */
  kind: DiagnosticType
  /** The diagnostic message. */
  message: string
  /** The location of a file containing the diagnostic. */
  path?: Path
  /** The location of the diagnostic object in a file. */
  location?: TextRange
  /** The id of related expression. */
  expressionId?: ExpressionId
  /** The stack trace. */
  stack: StackTraceElement[]
}

/** A representation of what kind of type a filesystem object can be. */
export type FileSystemObject =
  | {
      type: 'Directory'
      name: string
      path: Path
    }
  /**
   * A directory which contents have been truncated, i.e. with its subtree not listed any further
   * due to depth limit being reached.
   */
  | {
      type: 'DirectoryTruncated'
      name: string
      path: Path
    }
  | {
      type: 'File'
      name: string
      path: Path
    }
  /** Represents other, potentially unrecognized object. Example is a broken symbolic link. */
  | {
      type: 'Other'
      name: string
      path: Path
    }
  /** Represents a symbolic link that creates a loop. */
  | {
      type: 'SymlinkLoop'
      name: string
      path: Path
      /** A target of the symlink. Since it is a loop, target is a subpath of the symlink. */
      target: Path
    }

/**
 * A single component of a component group.
 * [Documentation](https://github.com/jdunkerley/enso/wiki/Language-Server-Protocol-Language-Server#librarycomponent)
 */
export interface LibraryComponent {
  /** The component name. */
  name: string
  /** The component shortcut. */
  shortcut?: string
}

/**
 * The component group provided by a library.
 * [Documentation](https://github.com/jdunkerley/enso/wiki/Language-Server-Protocol-Language-Server#librarycomponentgroup)
 */
export interface LibraryComponentGroup {
  /**
   * The fully qualified library name. A string consisting of a namespace and
   * a library name separated by the dot <namespace>.<library name>,
   * i.e. `Standard.Base`.
   */
  library: string
  /**
   * The group name without the library name prefix.
   *  E.g. given the `Standard.Base.Group 1` group reference,
   * the `name` field contains `Group 1`.
   */
  name: string
  color?: string
  icon?: string
  /** The list of components provided by this component group. */
  exports: LibraryComponent[]
}

/** A type an installed library declares in its `package.yaml` (`public-types:`). */
export interface LibraryPublicType {
  /** The type's name, as the library's `Main.enso` exports it. */
  name: string
  /** The library's qualified name, e.g. `Standard.SQLite`. */
  library: string
}

/** Why the runtime could not load a library, or (`EditionNotFound`) resolve the project's edition. */
export type LibraryLoadFailureKind =
  'NotInEdition' | 'DownloadFailed' | 'LocalMissing' | 'LoadingError' | 'EditionNotFound'

/** A library the runtime could not load (`library/loadFailed`, `library/listLoadFailures`). */
export interface LibraryLoadFailure {
  /** The library's qualified name, e.g. `Standard.Table`; `null` for `EditionNotFound`. */
  library: string | null
  /** The version the edition selected; for `EditionNotFound`, the project's edition name. */
  version: string | null
  kind: LibraryLoadFailureKind
  message: string
}

/** A library's version before and after an edition switch (`editions/checkSwitch`). */
export interface LibraryVersionChange {
  library: string
  /** `null` when the current edition does not resolve or does not define the library. */
  from: string | null
  to: string
}

export interface VisualizationConfiguration {
  /** An execution context of the visualization. */
  executionContextId: ContextId
  /**
   * A qualified name of the module to be used to evaluate the arguments for the visualization
   * expression.
   */
  visualizationModule: string
  /** An expression that creates a visualization. */
  expression: string | LSMethodPointer
  /** A list of arguments to pass to the visualization expression. */
  positionalArgumentsExpressions?: string[]
}

/** The call of a lambda that a client wants sampled (`executionContext/setCallSamples`). */
export interface CallSampleSelection {
  /** The lambda expression; the outermost lambda of a curried chain. */
  expressionId: ExpressionId
  /** 1-based. */
  call: number
}

/**
 * `stopped`: the execution was stopped before the lambda's host had its value. The counts are those
 * up to then, and `values` has what the selected call had computed by then.
 */
export type CallSampleStatus = 'sampled' | 'notReached' | 'notEvaluated' | 'notFound' | 'stopped'

/** Why an expression of a sampled body has no value in the sample. */
export type UnavailableReason = 'notExecuted' | 'tailCall' | 'stopped'

/**
 * What one selection got from an execution (`executionContext/callSamples`). A call is one
 * execution of the lambda's body; call numbers are 1-based.
 */
export interface CallSampleEntry {
  /** The lambda expression; the outermost lambda of a curried chain. */
  expressionId: ExpressionId
  /** The selected call this entry answers. */
  requestedCall: number
  status: CallSampleStatus
  /**
   * Changes only when the entry's contents are new: an entry sent again for a run that took the
   * host from the cache has the same snapshot as before.
   */
  snapshot: number
  totalCalls: number
  failedCalls: number
  firstFailedCall?: number
  /**
   * The values of the body's own expressions in the sampled call, in the item shape of
   * `executionContext/expressionUpdates`. Only for `sampled` and `stopped`. Never sent as
   * expression updates.
   */
  values?: ExpressionUpdate[]
  /**
   * Every other identified expression of the body, with the reason. Only for `sampled` and
   * `stopped`.
   */
  unavailable?: { expressionId: ExpressionId; reason: UnavailableReason }[]
}

export type SuggestionDatabaseUpdates = {
  updates: SuggestionsDatabaseUpdate[]
  currentVersion: number
}

/**
 * The failure of a visualization, or of an evaluation (`executeExpression`), that the user's Stop
 * has ended, or that it has left waiting: also of an attached visualization, which the next
 * execution evaluates again. It comes before the `executionEnded` of the Stop. The engine has the
 * same text (`ExecutionStoppedMessage` in its `Runtime.scala`).
 */
export const EXECUTION_STOPPED_MESSAGE = 'The execution was stopped.'

export type Notifications = {
  'text/autoSave': (param: { path: Path }) => void
  'text/didChange': (param: { edits: FileEdit[] }) => void
  'text/fileModifiedOnDisk': (param: { path: Path }) => void
  'executionContext/expressionUpdates': (param: {
    contextId: ContextId
    updates: ExpressionUpdate[]
  }) => void
  'executionContext/executionFailed': (param: { contextId: ContextId; message: string }) => void
  'executionContext/executionComplete': (param: { contextId: ContextId }) => void
  /**
   * An execution has begun, whoever asked for it. `executionEnded` follows when nothing of the
   * context runs any more. If the code of an execution that was given up still runs by the time the
   * next one begins, one `executionEnded` is for both. A context has one execution at a time. `writes` if it may write: its environment is `live`, or that of an
   * expression that it was asked to compute once. It is sent again, with `writes`, if an execution
   * that began without takes over a request for one with.
   */
  'executionContext/executionStarted': (param: { contextId: ContextId; writes: boolean }) => void
  /**
   * The execution has really ended: none of its code runs any more, and its expression updates and
   * call samples have been sent. `wasStopped` if `executionContext/interrupt` came since it began;
   * this is the answer to all of those. Also if the execution ended at an expression that an earlier
   * one has stopped, as one for a visualization does: asking again brings the same. An interrupt that
   * finds nothing running is answered by an `executionEnded` with no `executionStarted` before it,
   * maybe ahead of the response.
   */
  'executionContext/executionEnded': (param: { contextId: ContextId; wasStopped: boolean }) => void
  'executionContext/callSamples': (param: {
    contextId: ContextId
    /** The revision of the selections in force when the execution started. */
    revision: number
    samples: CallSampleEntry[]
  }) => void
  'executionContext/executionStatus': (param: {
    contextId: ContextId
    diagnostics: Diagnostic[]
  }) => void
  'search/suggestionsDatabaseUpdates': (param: SuggestionDatabaseUpdates) => void
  'file/event': (param: { path: Path; kind: FileEventKind }) => void
  'file/rootAdded': (param: { root: ContentRoot }) => void
  'file/rootRemoved': (param: object) => void
  'library/loadFailed': (param: LibraryLoadFailure) => void
  'refactoring/projectRenamed': (param: {
    oldNormalizedName: string
    newNormalizedName: string
    newName: string
  }) => void
}

export type Event<T extends keyof Notifications> = Parameters<Notifications[T]>[0]

export type ExecutionEnvironment = 'Design' | 'Live'

export type StackItem = ExplicitCall | LocalCall

export interface ExplicitCall {
  type: 'ExplicitCall'
  methodPointer: LSMethodPointer
  thisArgumentExpression?: string | undefined
  positionalArgumentsExpressions: string[]
}

export interface LocalCall {
  type: 'LocalCall'
  expressionId: ExpressionId
}

/** Serialize a {@link LSMethodPointer}. */
export function encodeMethodPointer(enc: encoding.Encoder, ptr: LSMethodPointer) {
  encoding.writeVarString(enc, ptr.module)
  encoding.writeVarString(enc, ptr.name)
  encoding.writeVarString(enc, ptr.definedOnType)
}

/** Whether one {@link StackItem} is deeply equal to another. */
export function stackItemsEqual(left: StackItem, right: StackItem): boolean {
  if (left.type !== right.type) return false

  if (left.type === 'ExplicitCall') {
    const explicitRight = right as ExplicitCall
    return methodPointerEquals(left.methodPointer, explicitRight.methodPointer)
  } else {
    const localRight = right as LocalCall
    return left.expressionId === localRight.expressionId
  }
}

export namespace response {
  export interface OpenTextFile {
    writeCapability: CapabilityRegistration | null
    content: string
    currentVersion: Checksum
  }

  export interface InitProtocolConnection {
    contentRoots: ContentRoot[]
    /** Optional protocol features of the server (`callSamples`); absent from older servers. */
    features?: string[]
  }

  export type FileContents = TextFileContents

  export interface FileExists {
    exists: boolean
  }

  export interface FileTree {
    tree: DirectoryTree
  }

  export interface FileList {
    paths: FileSystemObject[]
  }

  export interface FileInfo {
    attributes: FileAttributes
  }

  export interface ExecutionContext {
    contextId: ContextId
    canModify: CapabilityRegistration
    receivesUpdates: CapabilityRegistration
  }

  export interface GetSuggestionsDatabase {
    entries: SuggestionsDatabaseEntry[]
    currentVersion: number
  }

  export interface GetComponentGroups {
    componentGroups: LibraryComponentGroup[]
  }

  export interface ListLibraryPublicTypes {
    publicTypes: LibraryPublicType[]
  }

  export interface ListLibraryLoadFailures {
    failures: LibraryLoadFailure[]
  }

  /** Whether switching the project's parent edition would let it load its libraries. */
  export interface CheckEditionSwitch {
    /** The project's parent edition now, if it names one. */
    current: string | null
    target: string
    /** Every library checked (the failed ones and `Standard.Base`) loads without a download. */
    resolves: boolean
    changes: LibraryVersionChange[]
    stillMissing: string[]
  }

  export interface SetParentEdition {
    needsRestart?: boolean | null
  }

  export interface RenameSymbol {
    newName: string
  }
}

export interface LanguageServerError {
  code: LanguageServerErrorCode
  message: string
  payload?: Record<string, string | number> | Diagnostic
}

export enum LanguageServerErrorCode {
  // === Error API errors ===
  // https://github.com/enso-org/enso/blob/develop/engine/language-server/src/main/scala/org/enso/languageserver/protocol/json/ErrorApi.scala
  /**
   * The user doesn't have access to the requested resource.
   *
   * [Documentation](https://github.com/jdunkerley/enso/wiki/Language-Server-Protocol-Language-Server#accessdeniederror)
   */
  AccessDenied = 100,

  // === File Manager API errors ===
  // https://github.com/enso-org/enso/blob/develop/engine/language-server/src/main/scala/org/enso/languageserver/filemanager/FileManagerApi.scala
  /**
   * A miscellaneous file system error.
   *
   * [Documentation](https://github.com/jdunkerley/enso/wiki/Language-Server-Protocol-Language-Server#filesystemerror)
   */
  // eslint-disable-next-line @typescript-eslint/no-duplicate-enum-values
  FileSystem = 1000,
  /**
   * The requested content root could not be found.
   *
   * [Documentation](https://github.com/jdunkerley/enso/wiki/Language-Server-Protocol-Language-Server#contentrootnotfounderror)
   */
  ContentRootNotFound = 1001,
  /**
   * The requested file does not exist.
   *
   *[Documentation](https://github.com/jdunkerley/enso/wiki/Language-Server-Protocol-Language-Server#filenotfound)
   */
  // eslint-disable-next-line @typescript-eslint/no-duplicate-enum-values
  FileNotFound = 1003,
  /**
   * The file trying to be created already exists.
   *
   * [Documentation](https://github.com/jdunkerley/enso/wiki/Language-Server-Protocol-Language-Server#fileexists)
   */
  // eslint-disable-next-line @typescript-eslint/no-duplicate-enum-values
  FileExists = 1004,
  /**
   * The IO operation timed out.
   *
   * [Documentation](https://github.com/jdunkerley/enso/wiki/Language-Server-Protocol-Language-Server#operationtimeouterror)
   */
  // eslint-disable-next-line @typescript-eslint/no-duplicate-enum-values
  OperationTimeoutError = 1005,
  /**
   * The provided path is not a directory.
   *
   * [Documentation](https://github.com/jdunkerley/enso/wiki/Language-Server-Protocol-Language-Server#notdirectory)
   */
  NotDirectory = 1006,
  /**
   * The provided path is not a file.
   *
   * [Documentation](https://github.com/jdunkerley/enso/wiki/Language-Server-Protocol-Language-Server#notfile)
   */
  NotFile = 1007,
  /**
   * The streaming file write cannot overwrite a portion of the requested file.
   *
   * [Documentation](https://github.com/jdunkerley/enso/wiki/Language-Server-Protocol-Language-Server#cannotoverwrite)
   */
  CannotOverwrite = 1008,
  /**
   * The requested file read was out of bounds for the file's size.
   *
   * The actual length of the file is returned in `payload.fileLength`.
   *
   * [Documentation](https://github.com/jdunkerley/enso/wiki/Language-Server-Protocol-Language-Server#readoutofbounds)
   */
  ReadOutOfBounds = 1009,
  /**
   * The project configuration cannot be decoded.
   *
   * [Documentation](https://github.com/jdunkerley/enso/wiki/Language-Server-Protocol-Language-Server#cannotdecode)
   */
  CannotDecode = 1010,

  // === Execution API errors ===
  // https://github.com/enso-org/enso/blob/develop/engine/language-server/src/main/scala/org/enso/languageserver/runtime/ExecutionApi.scala
  /**
   * The provided execution stack item could not be found.
   *
   * [Documentation](https://github.com/jdunkerley/enso/wiki/Language-Server-Protocol-Language-Server#stackitemnotfounderror)
   */
  StackItemNotFound = 2001,
  /**
   * The provided exeuction context could not be found.
   *
   * [Documentation](https://github.com/jdunkerley/enso/wiki/Language-Server-Protocol-Language-Server#contextnotfounderror)
   */
  ContextNotFound = 2002,
  /**
   * The execution stack is empty.
   *
   * [Documentation](https://github.com/jdunkerley/enso/wiki/Language-Server-Protocol-Language-Server#emptystackerror)
   */
  EmptyStack = 2003,
  /**
   * The stack is invalid in this context.
   *
   * [Documentation](https://github.com/jdunkerley/enso/wiki/Language-Server-Protocol-Language-Server#invalidstackitemerror)
   */
  InvalidStackItem = 2004,
  /**
   * The provided module could not be found.
   *
   * [Documentation](https://github.com/jdunkerley/enso/wiki/Language-Server-Protocol-Language-Server#modulenotfounderror)
   */
  ModuleNotFound = 2005,
  /**
   * The provided visualization could not be found.
   */
  VisualizationNotFound = 2006,
  /**
   * The expression specified in the {@link VisualizationConfiguration} cannot be evaluated.
   *
   * If relevant, a {@link Diagnostic} containing error details is returned as `payload`.
   */
  VisualizationExpression = 2007,

  // === Text API errors ===
  // https://github.com/enso-org/enso/blob/develop/engine/language-server/src/main/scala/org/enso/languageserver/text/TextApi.scala
  /**
   * A file was not opened.
   *
   * [Documentation](https://github.com/jdunkerley/enso/wiki/Language-Server-Protocol-Language-Server#filenotopenederror)
   */
  FileNotOpened = 3001,
  /**
   * Validation has failed for a series of text edits.
   *
   * [Documentation](https://github.com/jdunkerley/enso/wiki/Language-Server-Protocol-Language-Server#texteditvalidationerror)
   */
  TextEditValidation = 3002,
  /**
   * The version provided by a client does not match the version computed by the server.
   *
   * [Documentation](https://github.com/jdunkerley/enso/wiki/Language-Server-Protocol-Language-Server#invalidversionerror)
   */
  InvalidVersion = 3003,
  /**
   * The client doesn't hold write lock to the buffer.
   *
   * [Documentation](https://github.com/jdunkerley/enso/wiki/Language-Server-Protocol-Language-Server#writedeniederror)
   */
  WriteDenied = 3004,

  // === Capability API errors ===
  // https://github.com/enso-org/enso/blob/develop/engine/language-server/src/main/scala/org/enso/languageserver/capability/CapabilityApi.scala
  /**
   * The requested capability is not acquired.
   *
   * [Documentation](https://github.com/jdunkerley/enso/wiki/Language-Server-Protocol-Language-Server#accessdeniederror)
   */
  CapabilityNotAcquired = 5001,

  // === Session API errors ===
  // https://github.com/enso-org/enso/blob/develop/engine/language-server/src/main/scala/org/enso/languageserver/session/SessionApi.scala
  /**
   * The request could not be proccessed, beacuse the session is not initialised.
   *
   * [Documentation](https://github.com/jdunkerley/enso/wiki/Language-Server-Protocol-Language-Server#sessionnotinitialisederror)
   */
  SessionNotInitialised = 6001,
  /**
   * The session is already initialised.
   *
   * [Documentation](https://github.com/jdunkerley/enso/wiki/Language-Server-Protocol-Language-Server#sessionalreadyinitialisederror)
   */
  SessionAlreadyInitialised = 6002,

  // === Search API errors ===
  // https://github.com/enso-org/enso/blob/develop/engine/language-server/src/main/scala/org/enso/languageserver/search/SearchApi.scala
  /**
   * There was an unexpected error accessing the suggestions database.
   *
   * [Documentation](https://github.com/jdunkerley/enso/wiki/Language-Server-Protocol-Language-Server#suggestionsdatabaseerror)
   */
  SuggestionsDatabase = 7001,
  /**
   * The project was not found in the root directory.
   *
   * [Documentation](https://github.com/jdunkerley/enso/wiki/Language-Server-Protocol-Language-Server#projectnotfounderror)
   */
  ProjectNotFound = 7002,
  /**
   * The module name could not be resolved for the given file.
   *
   * [Documentation](https://github.com/jdunkerley/enso/wiki/Language-Server-Protocol-Language-Server#modulenamenotresolvederror)
   */
  ModuleNameNotResolved = 7003,
  /**
   * The requested suggestion could not be found.
   *
   * [Documentation](https://github.com/jdunkerley/enso/wiki/Language-Server-Protocol-Language-Server#suggestionnotfounderror)
   */
  SuggestionNotFound = 7004,

  // === Library API errors ===
  // https://github.com/enso-org/enso/blob/develop/engine/language-server/src/main/scala/org/enso/languageserver/libraries/LibraryApi.scala
  /**
   * The requested edition could not be found.
   *
   * The requested edition is returned in `payload.editionName`.
   *
   * [Documentation](https://github.com/jdunkerley/enso/wiki/Language-Server-Protocol-Language-Server#editionnotfounderror)
   */
  EditionNotFound = 8001,
  /**
   * A local library with the specified namespace and name combination already exists, so it cannot be created again.
   *
   * [Documentation](https://github.com/jdunkerley/enso/wiki/Language-Server-Protocol-Language-Server#libraryalreadyexists)
   */
  LibraryAlreadyExists = 8002,
  /**
   * Authentication to the library repository was declined.
   *
   * [Documentation](https://github.com/jdunkerley/enso/wiki/Language-Server-Protocol-Language-Server#libraryrepositoryauthenticationerror)
   */
  LibraryRepositoryAuthentication = 8003,
  /**
   * A request to the library repository failed.
   *
   * [Documentation](https://github.com/jdunkerley/enso/wiki/Language-Server-Protocol-Language-Server#librarypublisherror)
   */
  LibraryPublish = 8004,
  /**
   * Uploading the library failed for network-related reasons.
   *
   * [Documentation](https://github.com/jdunkerley/enso/wiki/Language-Server-Protocol-Language-Server#libraryuploaderror)
   */
  LibraryUpload = 8005,
  /**
   * Downloading the library failed for network-related reasons, or the library was not found in the repository.
   *
   * The requested library is returned in `payload.namespace`, `payload.name`, and `payload.version`.
   *
   * [Documentation](https://github.com/jdunkerley/enso/wiki/Language-Server-Protocol-Language-Server#librarydownloaderror)
   */
  LibraryDownload = 8006,
  /**
   * A local library with the specified namespace and name combination was not found on the local libraries path.
   *
   * [Documentation](https://github.com/jdunkerley/enso/wiki/Language-Server-Protocol-Language-Server#locallibrarynotfound)
   */
  LocalLibraryNotFound = 8007,
  /**
   * A library could not be resolved. It was not defined in the edition, and the settings did not
   * allow to resolve local libraries, or it did not exist there either.
   *
   * The requested namespace and name are returned in `payload.namespace` and `payload.name`.
   *
   * [Documentation](https://github.com/jdunkerley/enso/wiki/Language-Server-Protocol-Language-Server#librarynotresolved)
   */
  LibraryNotResolved = 8008,
  /**
   * The chosen library name is invalid.
   *
   * A similar, valid name is returned in `payload.suggestedName`.
   *
   * [Documentation](https://github.com/jdunkerley/enso/wiki/Language-Server-Protocol-Language-Server#invalidlibraryname)
   */
  InvalidLibraryName = 8009,
  /**
   * The library preinstall endpoint could not properly find dependencies of the requested library.
   *
   * [Documentation](https://github.com/jdunkerley/enso/wiki/Language-Server-Protocol-Language-Server#dependencydiscoveryerror)
   */
  DependencyDiscovery = 8010,
  /**
   * The provided version string is not a valid semver version.
   *
   * The requested version is returned in `payload.version`.
   *
   * [Documentation](https://github.com/jdunkerley/enso/wiki/Language-Server-Protocol-Language-Server#invalidsemverversion)
   */
  InvalidSemverVersion = 8011,

  // === Refactoring API errors ===
  // https://github.com/enso-org/enso/blob/develop/engine/language-server/src/main/scala/org/enso/languageserver/refactoring/RefactoringApi.scala
  /**
   * An expression with the provided ID could not be found.
   *
   * [Documentation](https://github.com/jdunkerley/enso/wiki/Language-Server-Protocol-Language-Server#expressionnotfounderror)
   */
  ExpressionNotFound = 9001,
  /**
   * The refactoring operation was not able to apply the generated edits.
   *
   * [Documentation](https://github.com/jdunkerley/enso/wiki/Language-Server-Protocol-Language-Server#failedtoapplyedits)
   */
  FailedToApplyEdits = 9002,
  /**
   * Refactoring of the given expression is not supported.
   *
   * [Documentation](https://github.com/jdunkerley/enso/wiki/Language-Server-Protocol-Language-Server#refactoringnotsupported)
   */
  RefactoringNotSupported = 9003,
}
