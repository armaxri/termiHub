import { useEffect } from "react";
import { useSaveCurrentWorkspace } from "./useSaveCurrentWorkspace";

/** The mounted host's Update, or `null` while no host is mounted. */
let runUpdate: (() => void) | null = null;

/**
 * Run Update on the active workspace (#9001), through the same flow as the
 * Workspaces toolbar and the status-bar menu, drop-tabs confirm included. For
 * an offer whose own component may be gone by the time it is pressed, such as
 * a toast raised by a tab that was just replaced.
 */
export function requestActiveWorkspaceUpdate(): void {
  runUpdate?.();
}

/**
 * Keeps one {@link useSaveCurrentWorkspace} flow mounted, so
 * {@link requestActiveWorkspaceUpdate} works from anywhere and its
 * confirmation dialog has a place to render.
 */
export function WorkspaceUpdateHost() {
  const { updateActive, dialogs } = useSaveCurrentWorkspace();
  useEffect(() => {
    const run = () => void updateActive();
    runUpdate = run;
    return () => {
      if (runUpdate === run) runUpdate = null;
    };
  }, [updateActive]);
  return <>{dialogs}</>;
}
