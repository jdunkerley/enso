import * as json from 'lib0/json'
import { MAX_CACHED_SIDE, MAX_CONTACT_GAP } from 'ydoc-shared/ast'
import { z } from 'zod'

type Vector = z.infer<typeof vector>
const vector = z.tuple([z.number(), z.number()])
/** Whole, finite numbers: JSON can hold `1e309`, which is read as infinite. */
const wholeVector = z.tuple([z.number().int(), z.number().int()])

const visualizationProject = z.discriminatedUnion('project', [
  z.object({ project: z.literal('Builtin') }),
  z.object({ project: z.literal('CurrentProject') }),
  z.object({ project: z.literal('Library'), contents: z.string() }),
])

export type VisualizationMetadata = z.infer<typeof visualizationMetadata>
const visualizationMetadata = z
  .object({
    show: z.boolean().default(true),
    width: z.number().optional(),
    height: z.number().optional(),
    fullscreen: z.boolean().optional(),
    project: visualizationProject.optional(),
    name: z.string().optional(),
  })
  .passthrough()

const cachedSide = z.number().int().positive().max(MAX_CACHED_SIDE)
/** A size in a cached appearance, as the file holds it. */
export const cachedSize = z.object({ width: cachedSide, height: cachedSide })

/** A malformed part of a cache drops only itself. */
function cached<T extends z.ZodTypeAny>(part: T) {
  return part.optional().catch(() => undefined)
}

const cachedAppearance = z
  .object({
    color: cached(z.string().max(64)),
    icon: cached(z.string().max(64)),
    bareSize: cached(cachedSize),
    openSize: cached(cachedSize),
  })
  .transform((parts) => (Object.values(parts).some((part) => part != null) ? parts : undefined))

const displaced = z.object({
  home: vector,
  at: vector,
  by: z.array(
    z.object({
      id: z.string().uuid(),
      gap: z.number(),
      dir: z.enum(['down', 'right']),
    }),
  ),
  under: z.array(z.string().uuid()).optional(),
})

const contact = z.object({
  id: z.string().uuid(),
  gap: z.number().int().min(0).max(MAX_CONTACT_GAP).nullable(),
})

export type NodeMetadata = z.infer<typeof nodeMetadata>
const nodeMetadata = z
  .object({
    position: z
      .object({
        vector,
        // A place in a function frame, relative to the frame (see `NodePositionMetadata.inFrame`).
        // A malformed marker drops only the marker.
        inFrame: z
          .literal(true)
          .optional()
          .catch(() => undefined),
        // The parts of a home (see `NodePositionMetadata`). A malformed one drops only itself, and
        // of the contacts only the malformed ones are dropped.
        home: z
          .literal(true)
          .optional()
          .catch(() => undefined),
        contacts: z
          .array(z.unknown())
          .transform((contacts) =>
            contacts.flatMap((item) => {
              const parsed = contact.safeParse(item)
              return parsed.success ? [parsed.data] : []
            }),
          )
          .optional()
          .catch(() => undefined),
        earlier: wholeVector.optional().catch(() => undefined),
        // The height the user gave the node.
        h: z
          .number()
          .int()
          .positive()
          .optional()
          .catch(() => undefined),
        // The width the user gave the node; one out of range is dropped, as in `frameSize`.
        w: z
          .number()
          .int()
          .positive()
          .max(20000)
          .optional()
          .catch(() => undefined),
      })
      .catch((ctx) => {
        printError(ctx)
        return { vector: [0, 0] satisfies Vector }
      }),
    visualization: visualizationMetadata.optional().catch(() => undefined),
    colorOverride: z.string().optional(),
    displayMode: z.enum(['expanded', 'collapsed']).optional(),
    // A cache: a malformed value drops only this field, never the whole node record.
    cachedAppearance: cachedAppearance.optional().catch(() => undefined),
    // Layout state: a malformed value drops only this field, never the whole node record.
    displaced: displaced.optional().catch(() => undefined),
    // View state: a malformed value drops only this field, never the whole node record.
    frame: z
      .object({ open: z.boolean(), call: z.number().int().min(1).optional() })
      .optional()
      .catch(() => undefined),
    frameCall: z
      .number()
      .int()
      .min(1)
      .optional()
      .catch(() => undefined),
    frameSize: z
      // A scene-safe range: a size outside it is dropped, not laid out (it would push every neighbour).
      .object({ width: z.number().positive().max(20000), height: z.number().positive().max(20000) })
      .optional()
      .catch(() => undefined),
    argumentRows: z
      .literal(true)
      .optional()
      .catch(() => undefined),
  })
  .passthrough()

export type IdeMetadata = z.infer<typeof ideMetadata>
const ideMetadata = z
  .object({
    node: z.record(z.string().uuid(), nodeMetadata),
    widget: z.optional(z.record(z.string().uuid(), z.record(z.string(), z.unknown()))),
    // The ydoc diff algorithm places the snapshot at the end of the metadata.
    // Making it the last field prevents unnecessary edits.
    snapshot: z.string().optional(),
  })
  .passthrough()
  .default(() => defaultMetadata().ide)
  .catch((ctx) => {
    printError(ctx)
    return defaultMetadata().ide
  })

export type Metadata = z.infer<typeof metadata>
export const metadata = z
  .object({
    ide: ideMetadata,
  })
  .passthrough()
  .catch((ctx) => {
    printError(ctx)
    return defaultMetadata()
  })

const idMapValue = z.object({
  value: z.number(),
})

const idMapRange = z.object({
  index: idMapValue,
  size: idMapValue,
})

export type IdMapEntry = z.infer<typeof idMapEntry>
export const idMapEntry = z.tuple([idMapRange, z.string().uuid()])

export type IdMap = z.infer<typeof idMap>
export const idMap = z.array(idMapEntry).catch((ctx) => {
  printError(ctx)
  return []
})

/**
 * What is known without a (well-formed) metadata section: nothing. It has no `widget`, where an empty
 * one would say that the file has no widget metadata any more (`applyWidgetMetadataFromFile`).
 */
function defaultMetadata() {
  return {
    ide: {
      node: {},
      import: {},
    },
  }
}

function printError(ctx: { error: z.ZodError; input: any }) {
  console.error('=== METADATA PARSE ERROR ===')
  console.error('Error:', ctx.error.issues)
  console.error('Input:', ctx.input)
  console.error('============================')
}

/**
 * Parses the metadata JSON string if provided. If parts of the metadata are missing or invalid,
 * they are filled in with default values.
 *
 * Failure to parse the metadata JSON string is logged to the console.
 */
export function tryParseMetadataOrFallback(metadataJson: string | undefined | null): Metadata {
  if (metadataJson == null) return defaultMetadata()
  const parsedMeta = tryParseJson(metadataJson)
  return metadata.parse(parsedMeta)
}

/** Return a parsed {@link IdMap} from a JSON string, or a default value if parsing failed. */
export function tryParseIdMapOrFallback(idMapJson: string | undefined | null): IdMap {
  if (idMapJson == null) return []
  const parsedIdMap = tryParseJson(idMapJson)
  return idMap.parse(parsedIdMap)
}

/** Parse a JSON string, or return `null` if parsing failed instead of throwing an error. */
function tryParseJson(jsonString: string) {
  try {
    return json.parse(jsonString)
  } catch (error) {
    console.error('Failed to parse metadata JSON:')
    console.error(error)
    return null
  }
}
