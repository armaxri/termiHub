import { useEffect, useRef } from "react";
import { useAppStore } from "@/store/appStore";
import { registerPaneSessionControls } from "@/services/paneSessionControls";
import type { FileBrowserTabState } from "@/types/terminal";

/**
 * Put a file-browser tab's pane under the tab session rules (#9550), as a
 * remote desktop's is (#9542): report its state to the store
 * (`fileBrowserTabStates`, cleared on unmount) and give the tab-strip and
 * maximized-title menus its Disconnect and Reconnect through
 * `paneSessionControls`. Reconnect only runs once the session ended or the
 * connect failed.
 */
export function useFileBrowserPaneSession(
  tabId: string,
  phase: FileBrowserTabState,
  disconnect: () => void,
  reconnect: () => void
): void {
  const setState = useAppStore((s) => s.setFileBrowserTabState);
  const clearState = useAppStore((s) => s.clearFileBrowserTabState);
  useEffect(() => {
    setState(tabId, phase);
  }, [tabId, phase, setState]);
  useEffect(() => () => clearState(tabId), [tabId, clearState]);

  const latest = useRef({ phase, disconnect, reconnect });
  latest.current = { phase, disconnect, reconnect };
  useEffect(
    () =>
      registerPaneSessionControls(tabId, {
        disconnect: () => latest.current.disconnect(),
        reconnect: () => {
          const { phase: now, reconnect: run } = latest.current;
          if (now === "failed" || now === "ended") run();
        },
      }),
    [tabId]
  );
}
