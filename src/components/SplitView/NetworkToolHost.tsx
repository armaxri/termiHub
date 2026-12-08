import { lazy, Suspense, useEffect, useMemo } from "react";
import { createPortal } from "react-dom";

import { useAppStore } from "@/store/appStore";
import type { NetworkDiagnosticMeta } from "@/types/terminal";
import {
  networkToolElement,
  networkToolElementIds,
  releaseNetworkToolElement,
} from "./networkToolElements";

const NetworkDiagnosticPanel = lazy(() =>
  import("@/components/NetworkTools/NetworkDiagnosticPanel").then((m) => ({
    default: m.NetworkDiagnosticPanel,
  }))
);

/**
 * Renders every network tool tab's panel exactly once, into the tab's own
 * element (#6873). A {@link NetworkToolSlot} in the tab's pane or in the zoom
 * overlay shows that element, so there is never a second, empty copy of a
 * tool, and a run keeps streaming whichever slot shows it, or none.
 */
export function NetworkToolHost() {
  const tabContent = useAppStore((s) => s.tabContent);
  const tools = useMemo(
    () =>
      Object.entries(tabContent).flatMap(([tabId, content]) =>
        content.contentType === "network-diagnostic" && content.networkDiagnosticMeta
          ? [{ tabId, meta: content.networkDiagnosticMeta as NetworkDiagnosticMeta }]
          : []
      ),
    [tabContent]
  );

  // A closed tab's element goes with it.
  useEffect(() => {
    const open = new Set(tools.map((t) => t.tabId));
    for (const tabId of networkToolElementIds()) {
      if (!open.has(tabId)) releaseNetworkToolElement(tabId);
    }
  }, [tools]);

  return (
    <>
      {tools.map(({ tabId, meta }) =>
        createPortal(
          <Suspense fallback={null}>
            <NetworkDiagnosticPanel tabId={tabId} meta={meta} isVisible={true} />
          </Suspense>,
          networkToolElement(tabId),
          tabId
        )
      )}
    </>
  );
}
