import { isIconName, type Icon } from '@/util/iconMetadata/iconName'
import { modeOklch, modeRgb, parse, useMode } from 'culori/fn'
import { MAX_CACHED_SIDE, type CachedSize } from 'ydoc-shared/ast'

// `culori/fn` parses only the colour spaces registered with it; these cover every colour the
// IDE produces (hex and `rgb()` group colours, `oklch()` type colours). Registering is idempotent.
useMode(modeRgb)
useMode(modeOklch)

/**
 * The longest colour or icon name the file format accepts (`.max(64)` in `app/ydoc-server/src/fileFormat.ts`).
 * Anything longer would be written here, then make the whole `cachedAppearance` invalid on reload.
 */
export const MAX_CACHED_APPEARANCE_FIELD_LENGTH = 64

/** A node's cached appearance, after validation: safe to use as a CSS colour and an icon name. */
export interface ValidCachedAppearance {
  color?: string
  icon?: Icon
  bareSize?: CachedSize
  openSize?: CachedSize
}

/**
 * Validate a cached appearance read from the file (which may have been edited by hand). Invalid
 * parts, including any longer than the file format allows, are dropped individually; `undefined` if nothing valid remains.
 */
export function sanitizeCachedAppearance(
  raw: { readonly [K in keyof ValidCachedAppearance]?: unknown } | null | undefined,
): ValidCachedAppearance | undefined {
  if (raw == null) return undefined
  const color = isShortString(raw.color) && parse(raw.color) != null ? raw.color : undefined
  const icon = isShortString(raw.icon) && isIconName(raw.icon) ? raw.icon : undefined
  const bareSize = validSize(raw.bareSize)
  const openSize = validSize(raw.openSize)
  if (color == null && icon == null && !bareSize && !openSize) return undefined
  return {
    ...(color != null ? { color } : {}),
    ...(icon != null ? { icon } : {}),
    ...(bareSize ? { bareSize } : {}),
    ...(openSize ? { openSize } : {}),
  }
}

/** The size, if both its sides are whole pixels in the range the file format accepts. */
function validSize(value: unknown): CachedSize | undefined {
  if (value == null || typeof value !== 'object') return undefined
  const { width, height } = value as { width?: unknown; height?: unknown }
  return isSide(width) && isSide(height) ? { width, height } : undefined
}

function isSide(value: unknown): value is number {
  return Number.isInteger(value) && Number(value) > 0 && Number(value) <= MAX_CACHED_SIDE
}

/** Whether `value` is a string short enough for the file format to accept. */
function isShortString(value: unknown): value is string {
  return typeof value === 'string' && value.length <= MAX_CACHED_APPEARANCE_FIELD_LENGTH
}
