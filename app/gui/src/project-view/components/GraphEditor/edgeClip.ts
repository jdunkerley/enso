import type { Rect } from '@/util/data/rect'

/** A rectangle (with rounded corners) an edge is hidden inside. */
export interface EdgeMask {
  rect: Rect
  radius: number
}

/**
 * The clip paths that hide an edge inside every mask. One path can only say "inside the bounds but
 * outside the masks" with the \`evenodd\` rule, which shows the edge again where two masks overlap,
 * so each mask gets a clip path of its own, to be applied one inside the other: what is left is
 * outside every mask, overlapping or not.
 * @param boundsPath - The edge's bounds (expanded enough for its width and markers), as an SVG path.
 */
export function edgeClipPaths(boundsPath: string, masks: readonly EdgeMask[]): string[] {
  return masks.map(
    (mask) => `path(evenodd, "${boundsPath} ${mask.rect.asSvgPath(mask.radius)}") view-box`,
  )
}
