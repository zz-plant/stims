/**
 * Sources that must land in the editor as their own undo step.
 *
 * The editor writes every source the session sends it into CodeMirror's
 * history, and CodeMirror joins a change to the one before it when they come
 * within half a second. That joining is what keeps a warp-gizmo drag, which
 * sends a source per frame, one Undo away. A pinch or twirl on the stage is a
 * single completed gesture, though: two quick ones, or one right after a
 * typed edit, must not come off together on one Undo (#1683).
 *
 * The gesture marks the source it sends; the editor takes the mark when that
 * source arrives and isolates the change in history.
 */
let pendingUndoStep: string | null = null;

/** Mark `source` as one undo step when it next reaches the editor. */
export function markEditorUndoStep(source: string): void {
  pendingUndoStep = source;
}

/** True, once, when `source` is the one last marked. */
export function takeEditorUndoStep(source: string): boolean {
  if (pendingUndoStep === null || pendingUndoStep !== source) return false;
  pendingUndoStep = null;
  return true;
}
