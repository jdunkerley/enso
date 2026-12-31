/**
 * @file This module defines the Project Manager types.
 * @see
 * https://github.com/jdunkerley/enso/wiki/Project-Manager-Shim
 */
import type * as dateTime from '../../utilities/data/dateTime.js'
import * as newtype from '../../utilities/data/newtype.js'
import type * as backend from '../Backend.js'
import type { EngineLoggingOptions } from '../engineLogs.js'

/** Possible actions to take when a component is missing. */
export enum MissingComponentAction {
  fail = 'Fail',
  install = 'Install',
  forceInstallBroken = 'ForceInstallBroken',
}

/** Metadata for a JSON-RPC error. */
export interface JSONRPCError {
  readonly code: number
  readonly message: string
  readonly data?: unknown
}

/** Fields common to all return values of any JSON-RPC call. */
interface JSONRPCBaseResponse {
  readonly jsonrpc: '2.0'
  readonly id: number
}

/** The return value of a successful JSON-RPC call. */
interface JSONRPCSuccessResponse<T> extends JSONRPCBaseResponse {
  readonly result: T
}

/** The return value of a failed JSON-RPC call. */
interface JSONRPCErrorResponse extends JSONRPCBaseResponse {
  readonly error: JSONRPCError
}

/** The return value of a JSON-RPC call. */
export type JSONRPCResponse<T> = JSONRPCErrorResponse | JSONRPCSuccessResponse<T>

/** A UUID. */
export type UUID = newtype.Newtype<string, 'UUID'>
/** Create a {@link UUID}. */
export const UUID = newtype.newtypeConstructor<UUID>()

/** A filesystem path. */
export type Path = newtype.Newtype<string, 'Path'>
/** Create a {@link Path}. */
export const Path = newtype.newtypeConstructor<Path>()

/** An ID of a directory. */
export type DirectoryId = newtype.Newtype<string, 'DirectoryId'>
/** Create a {@link DirectoryId}. */
export const DirectoryId = newtype.newtypeConstructor<DirectoryId>()

/** A name of a project. */
export type ProjectName = newtype.Newtype<string, 'ProjectName'>
/** Create a {@link ProjectName}. */
export const ProjectName = newtype.newtypeConstructor<ProjectName>()
/**
 * The newtype's `TypeName` is intentionally different from the name of this type alias,
 * to match the backend's newtype.
 */
export type UTCDateTime = dateTime.Rfc3339DateTime
/** Create a {@link UTCDateTime}. */
export const UTCDateTime = newtype.newtypeConstructor<UTCDateTime>()

/** Details of a project. */
export interface ProjectMetadata {
  /** The name of the project. */
  readonly name: string
  /** The namespace of the project. */
  readonly namespace: string
  /** The project id. */
  readonly id: UUID
  /**
   * The Enso Engine version to use for the project, represented by a semver version
   * string.
   *
   * If the edition associated with the project could not be resolved, the
   * engine version may be missing.
   */
  readonly engineVersion?: string
  /** The project creation time. */
  readonly created: dateTime.Rfc3339DateTime
  /** The last opened datetime. */
  readonly lastOpened?: dateTime.Rfc3339DateTime
  /** Names of the project's labels; only names of existing labels are listed. */
  readonly labels?: readonly backend.LabelName[]
}

/** Attributes of a file or folder. */
export interface Attributes {
  readonly creationTime: dateTime.Rfc3339DateTime
  readonly lastAccessTime: dateTime.Rfc3339DateTime
  readonly lastModifiedTime: dateTime.Rfc3339DateTime
  readonly byteSize: number
}

/** Metadata for an arbitrary file system entry. */
export type FileSystemEntry = DirectoryEntry | FileEntry | ProjectEntry | DatalinkEntry

/** Metadata for a `<name>.datalink` file. */
export interface DatalinkEntry {
  readonly type: 'DatalinkEntry'
  readonly path: Path
  readonly attributes: Attributes
}

/** Metadata for a file. */
export interface FileEntry {
  readonly type: 'FileEntry'
  readonly path: Path
  readonly attributes: Attributes
}

/** Metadata for a directory. */
export interface DirectoryEntry {
  readonly type: 'DirectoryEntry'
  readonly path: Path
  readonly attributes: Attributes
}

/** Metadata for a project. */
export interface ProjectEntry {
  readonly type: 'ProjectEntry'
  readonly path: Path
  readonly metadata: ProjectMetadata
  readonly attributes: Attributes
}

/** A value specifying the hostname and port of a socket. */
export interface IpWithSocket {
  readonly host: string
  readonly port: number
}

/** The return value of the "create project" endpoint. */
export interface CreateProject {
  readonly projectId: UUID
  readonly projectName: string
  readonly projectPath: Path
  readonly projectNormalizedName: string
}

/** The return value of the "open project" endpoint. */
export interface OpenProject {
  readonly projectId: UUID
  readonly languageServerJsonAddress: IpWithSocket
  readonly languageServerYdocAddress?: IpWithSocket
  /** What a client of the ydoc server sends as `token=`. */
  readonly languageServerYdocToken?: string
  readonly projectName: ProjectName
  readonly projectNormalizedName: string
  readonly projectNamespace: string
}

/** The return value of the "list available engine versions" endpoint. */
export interface EngineVersion {
  readonly version: string
  readonly markedAsBroken: boolean
}

/** The return value of the "list available engine versions" endpoint. */
export interface VersionList {
  readonly versions: readonly EngineVersion[]
}

/** The return value of the "duplicate project" endpoint. */
export interface DuplicatedProject {
  readonly projectId: UUID
  readonly projectName: string
  readonly projectPath: Path
  readonly projectNormalizedName: string
}

/** A project that is currently opening. */
interface OpenInProgressProjectState {
  readonly state: backend.ProjectState.openInProgress
  readonly data: Promise<OpenProject>
}

/** A project that is currently opened. */
interface OpenedProjectState {
  readonly state: backend.ProjectState.opened
  readonly data: OpenProject
}

/**
 * Possible states and associated metadata of a project.
 * The "closed" state is omitted as it is the default state.
 */
export type ProjectState = OpenedProjectState | OpenInProgressProjectState

/** Parameters for the "open project" endpoint. */
export interface OpenProjectParams {
  readonly projectId: UUID
  readonly missingComponentAction: MissingComponentAction
  readonly projectsDirectory: Path
  /** Extra logging for the engine this open starts. */
  readonly engineLogging?: EngineLoggingOptions
}

/** Parameters for the "close project" endpoint. */
export interface CloseProjectParams {
  readonly projectId: UUID
  readonly projectsDirectory: Path
}

/** Parameters for the "create project" endpoint. */
export interface CreateProjectParams {
  readonly name: ProjectName
  readonly projectTemplate?: string
  readonly version?: string
  readonly missingComponentAction?: MissingComponentAction
  readonly projectsDirectory?: Path
}

/** Parameters for the "rename project" endpoint. */
export interface RenameProjectParams {
  readonly projectId: UUID
  readonly name: ProjectName
  readonly projectsDirectory: Path
}

/** Parameters for the "duplicate project" endpoint. */
export interface DuplicateProjectParams {
  readonly projectId: UUID
  readonly projectsDirectory: Path
}

/** Parameters for the "delete project" endpoint. */
export interface DeleteProjectParams {
  readonly projectId: UUID
  readonly projectsDirectory: Path
}

/** Parameters for the "create label" endpoint. */
export interface CreateLabelParams {
  readonly value: backend.LabelName
  readonly color: backend.LChColor
}

/** Parameters for the "delete label" endpoint. */
export interface DeleteLabelParams {
  readonly id: backend.TagId
}

/** Parameters for the "set project labels" endpoint. */
export interface SetProjectLabelsParams {
  readonly projectPath: Path
  /** The complete new list of label names. */
  readonly labels: readonly backend.LabelName[]
}

/** A recently opened local project. */
export interface RecentProjectEntry {
  /** The project directory. */
  readonly path: Path
  /** The project's id from its `.enso/project.json`. */
  readonly projectId: UUID
  readonly openedAt: dateTime.Rfc3339DateTime
}

/** A version summary: the id of a version and when it was saved. */
export interface VersionSummary {
  readonly id: string
  /** ISO-8601. */
  readonly date: string
}

/** A local secret's name and times; never its value. */
export interface LocalSecretSummary {
  readonly name: string
  readonly created: string
  readonly updated: string
}

/** The state of the local secrets file and its key, and where the key comes from. */
export type LocalSecretsStatus = (
  | { readonly state: 'empty' }
  | { readonly state: 'ready'; readonly keyCreated: string }
  | { readonly state: 'missing' }
  /** The keychain could not be read: the key may exist, so the secrets must not be reset. */
  | { readonly state: 'unavailable' }
  /** The keychain's item for the key is not a key: only a reset, or repairing it, helps. */
  | { readonly state: 'damaged' }
  | { readonly state: 'wrong' }
  /** The key is no use and `ENSO_SECRETS_KEY` is set: put it right; never reset. */
  | { readonly state: 'invalidVariable' }
  | { readonly state: 'wrongVariable' }
  /** `ENSO_SECRETS_KEY` is set but empty, and the keychain's key, used then, is lost. */
  | { readonly state: 'emptyVariable' }
) & { readonly keyFromEnvironment: boolean }

/**
 * A bundled sample's state in `<projects>/Samples`: as bundled, edited by the user, edited with a
 * changed bundle to update to, deleted, or unreadable.
 */
export type SampleState = 'current' | 'edited' | 'updateAvailable' | 'missing' | 'unreadable'

/** The bundled samples, and where they are installed. */
export interface SamplesStatus {
  /** `<projects>/Samples`. */
  readonly directory: Path
  readonly samples: readonly {
    readonly name: string
    readonly path: Path
    readonly state: SampleState
    /**
     * How an update keeps the user's edits: in version history (`version`), or as the copy
     * `copyName` (`copy`); `null` when there are none.
     */
    readonly route: 'version' | 'copy' | null
    readonly copyName: string | null
    /**
     * Files of a versioned sample that git ignores and an update would overwrite: they are in no
     * version, so the sample is kept as a copy instead. Empty otherwise.
     */
    readonly ignoredChanges: readonly string[]
  }[]
}

/** What an update of samples did. */
export interface SamplesUpdateResult {
  readonly updated: readonly string[]
  /** Samples updated as a new version, their edits saved as the version before. */
  readonly versioned: readonly string[]
  /** The names edited copies were kept under. */
  readonly kept: readonly string[]
  /** Kept copies whose `package.yaml` still has the sample's name: the user should rename them. */
  readonly unrenamed: readonly string[]
  /** Versioned samples whose edits could not be saved as a version, so a copy was kept; and why. */
  readonly fellBack: readonly { readonly name: string; readonly error: string }[]
  /** What Update All could not update, and why. */
  readonly failed: readonly { readonly name: string; readonly error: string }[]
}

/** What is known about a local project's versioning. */
export interface VersioningStatus {
  readonly git: boolean
  readonly repoRoot: Path | null
  readonly changed: boolean
  readonly lastVersion: VersionSummary | null
  /** Git's message when the repository cannot be used (mid-merge, locked, ...). */
  readonly blocked: string | null
  /**
   * Whether the user has agreed to have the repository versioned. Nothing is committed to a
   * repository until it is enabled (see `ProjectManager.enableVersioning`).
   */
  readonly enabled: boolean
  /** The user turned versioning off for this repository; it is enabled again only explicitly. */
  readonly optedOut: boolean
}

/** A saved version of a local project. */
export interface VersionEntry extends VersionSummary {
  readonly author: { readonly name: string; readonly email: string }
  readonly comment: string
  readonly isLatest: boolean
}
