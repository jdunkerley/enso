/** @file Keeps what an open function frame pushes in the undo step that opened it. */
import type { NodeId } from '$/providers/openedProjects/graph/graphDatabase'
import type { UndoStep } from '$/providers/openedProjects/module/undoHold'
import type { ModuleUpdate } from 'ydoc-shared/ast'
import { isLocalUserActionOrigin } from 'ydoc-shared/yjsModel'

/** The metadata that says where nodes are, and which frames they make room for. */
const LAYOUT_KEYS = ['position', 'displaced', 'frame', 'frameLaidOut']

interface StepManager {
  topStep(): UndoStep | undefined
  canContinueStep(step: UndoStep): boolean
  continueStep(step: UndoStep, f: () => void): void
}

/**
 * The undo step that opened each function frame.
 *
 * A frame is opened with estimated sizes, and laid out again once its parts are measured. Those
 * later pushes belong to the opening. Written off the undo stack, they would hide the positions the
 * steps around them wrote: `Y.UndoManager` does not restore a value that an untracked change has
 * replaced, so undo would skip those steps, and redo would open the frame over its neighbours. So
 * they are added to the opening's step while it is the last one. After any other step they are
 * derived writes like any other.
 */
export function useOpeningSteps(manager: StepManager) {
  const steps = new Map<NodeId, UndoStep>()
  let continuing = false
  const canContinue = (hostId: NodeId) => {
    const step = steps.get(hostId)
    return step != null && manager.canContinueStep(step)
  }
  return {
    /** The host's frame was opened by the edit just made. */
    opened(hostId: NodeId) {
      const step = manager.topStep()
      if (step) steps.set(hostId, step)
      else steps.delete(hostId)
    },
    canContinue,
    /** Make the changes of `f` part of the step that opened the host's frame. */
    continue(hostId: NodeId, f: () => void) {
      const step = steps.get(hostId)
      if (step == null || !canContinue(hostId)) return f()
      continuing = true
      try {
        manager.continueStep(step, f)
      } finally {
        continuing = false
      }
    },
    /**
     * To be called with every update of the module. A step is no longer continued once something
     * outside of the undo steps moved nodes (undoing a step that wrote over such a change would
     * remove a node's position without having one to restore), or opened or closed a frame or laid
     * it out (another client: the room is then that frame's, not the step's).
     */
    onUpdate(update: ModuleUpdate) {
      if (continuing || steps.size === 0) return
      if (update.origin != null && isLocalUserActionOrigin(update.origin)) return
      if (update.metadataUpdated.some(({ changes }) => LAYOUT_KEYS.some((key) => changes.has(key))))
        steps.clear()
    },
  }
}
