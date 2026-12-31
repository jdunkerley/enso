import { Err, Ok, type Result } from 'enso-common/src/utilities/data/result'
import * as map from 'lib0/map'
import { shallowReactive, toRaw } from 'vue'
import type {
  ExpressionUpdatePayload,
  MethodCall,
  ProfilingInfo,
  Uuid,
} from 'ydoc-shared/languageServerTypes'
import {
  isInFrameRequest,
  Visualizations,
  VisualizationSlotView,
  type VisRequestId,
  type VisualizationId,
} from 'ydoc-shared/visualizations'
import type { DistributedProject } from 'ydoc-shared/yjsModel'
import type * as Y from 'yjs'

export interface ExpressionInfo {
  typename: string | undefined
  methodCall: MethodCall | undefined
  payload: ExpressionUpdatePayload
  profilingInfo: ProfilingInfo[]
}

/** The data of a visualization, and the question it answers. */
interface VisualizationData {
  readonly data: Result<string>
  /** What was visualized how, apart from the arguments (see {@link subjectOf}). */
  readonly subject: string
  /** The visualization has asked again, with other arguments, and has no answer yet. */
  readonly pending: boolean
}

/**
 * Holds the latest available visualization response per visualization id.
 *
 * Reads slots from the vis subdoc. For each `visualizationId`,
 * the registry picks the slot with the largest `createdAt`
 * that has been answered (`ready` or `failed`), decodes its
 * response bytes as UTF-8 JSON (to keep the existing `getRawData` contract),
 * and exposes it reactively.
 *
 * A changed request replaces the slot by a new one, still `pending`, in one transaction (Note [A
 * Modify Is One Transaction]). Until it is answered:
 * - {@link getLatestData} still gives the answer to the request before, said to be `pending`, when
 *   only the arguments changed: a visualization keeps showing its data, and keeps its state (#1099);
 * - {@link getRawData} gives none: a widget query must tell the answer to its question from the one
 *   to the question before, also when the two are equal.
 */
export class VisualizationDataRegistry {
  private readonly visualizationValues: Map<Uuid, VisualizationData>
  private vis: Visualizations | null = null
  private unobserveVisDoc: (() => void) | null = null
  private unobserveSlots: (() => void) | null = null

  /** TODO: Add docs */
  constructor(projectModel: DistributedProject) {
    this.visualizationValues = shallowReactive(new Map())

    this.unobserveVisDoc = projectModel.observeVisualizationsDoc((doc) => {
      this.rebindToDoc(doc)
    })
  }

  private rebindToDoc(doc: Y.Doc | null) {
    this.unobserveSlots?.()
    this.unobserveSlots = null
    if (!doc) {
      this.vis = null
      this.visualizationValues.clear()
      return
    }
    // Subdoc contents only sync once it is loaded; see the corresponding
    // comment in `executionContext.ts::subscribeToVisualizationsDoc`. Safe
    // to call more than once because Yjs treats load() as idempotent.
    doc.load()
    const vis = new Visualizations(doc)
    this.vis = vis
    const observer = () => this.recompute()
    vis.slots.observeDeep(observer)
    this.unobserveSlots = () => vis.slots.unobserveDeep(observer)
    this.recompute()
  }

  /**
   * Walks all slots and picks the most recently answered slot per vis id.
   *
   * Skips `inFrame` slots: those are one-shot `executeExpression` requests
   * whose response the caller awaits directly via the slot, with no need to
   * cache by `visualizationId`.
   *
   * It runs whenever a slot is written, so also inside whatever effect or computed writes one (the
   * component browser's preview): it reads the values untracked, or the answer to any slot would
   * run that effect again.
   */
  private recompute() {
    const vis = this.vis
    if (!vis) return

    const latest = new Map<string, { view: VisualizationSlotView; createdAt: number }>()
    /** The subjects of the slots without an answer. */
    const pending = new Map<string, Set<string>>()
    for (const view of vis.entries()) {
      if (isInFrameRequest(view.request)) continue
      const visIdStr = (view.visualizationId as string | undefined) ?? undefined
      if (!visIdStr) continue
      if (view.status !== 'ready' && view.status !== 'failed') {
        map.setIfUndefined(pending, visIdStr, () => new Set<string>()).add(subjectOf(view))
        continue
      }
      const createdAt = view.createdAt ?? 0
      const existing = latest.get(visIdStr)
      if (!existing || existing.createdAt < createdAt) {
        latest.set(visIdStr, { view, createdAt })
      }
    }

    // Insert / update entries for each visualization id we saw.
    for (const [visId, { view }] of latest) {
      this.commit(visId as Uuid, view)
    }

    // Without an answered slot: the data stays while the same is asked with other arguments, and
    // goes when nothing is asked any more, or something else.
    for (const [key, current] of Array.from(toRaw(this.visualizationValues))) {
      if (latest.has(key)) continue
      if (!pending.get(key)?.has(current.subject)) this.visualizationValues.delete(key)
      else if (!current.pending) this.visualizationValues.set(key, { ...current, pending: true })
    }
  }

  private commit(visId: Uuid, view: VisualizationSlotView) {
    const current = toRaw(this.visualizationValues).get(visId)
    const data = decodeAnswer(view)
    if (data == null) return
    const same = current != null && sameData(current.data, data)
    const subject = subjectOf(view)
    if (same && !current.pending && current.subject === subject) return
    // The same answer is the same object: one who shows it need not show it again.
    this.visualizationValues.set(visId, {
      data: same ? current.data : data,
      subject,
      pending: false,
    })
  }

  /**
   * Decoded visualization response for the given id, or null if none has been received for what it
   * asks now.
   */
  getRawData(visualizationId: Uuid): Result<string> | null {
    const current = this.visualizationValues.get(visualizationId)
    return current == null || current.pending ? null : current.data
  }

  /**
   * The latest response for the given id, also while it is `pending`: while the visualization has
   * asked again with other arguments, and the answer has not come.
   */
  getLatestData(visualizationId: Uuid): { data: Result<string> | null; pending: boolean } {
    const current = this.visualizationValues.get(visualizationId)
    return { data: current?.data ?? null, pending: current?.pending ?? false }
  }

  /** Release observers. */
  dispose() {
    this.unobserveSlots?.()
    this.unobserveSlots = null
    this.unobserveVisDoc?.()
    this.unobserveVisDoc = null
  }
}

/** What a slot visualizes, and with which function: everything it asks but the arguments. */
function subjectOf(view: VisualizationSlotView): string {
  const { visualizationModule, expression } = view.request ?? {}
  return JSON.stringify([view.nodeExternalId, visualizationModule, expression])
}

/** The answer in a slot; `null` when it has none to read. */
function decodeAnswer(view: VisualizationSlotView): Result<string> | null {
  if (view.status === 'failed')
    return Err(view.failure?.message ?? 'Visualization evaluation failed')
  const bytes = view.response
  if (bytes == null) return null
  try {
    return Ok(new TextDecoder('utf-8', { fatal: false }).decode(bytes))
  } catch {
    return Err('Failed to decode visualization response as UTF-8')
  }
}

function sameData(a: Result<string>, b: Result<string>): boolean {
  return a.ok ? b.ok && a.value === b.value : !b.ok && a.error.payload === b.error.payload
}

// Re-exports to stabilize the registry's import surface for unit tests.
export type { VisRequestId, VisualizationId }
