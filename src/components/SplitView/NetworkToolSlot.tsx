import { useLayoutEffect, useRef } from "react";

import { networkToolElement } from "./networkToolElements";

interface NetworkToolSlotProps {
  /** The network tool tab whose panel this slot shows. */
  tabId: string;
  /** Whether the slot is on screen; only a shown slot takes the panel. */
  isVisible: boolean;
}

/**
 * Where a network tool tab's panel shows (#6873): the tab's pane, or the zoom
 * overlay. Like a terminal slot, it adopts the one element the tab's panel is
 * rendered into ({@link NetworkToolHost}) instead of mounting a copy, so
 * zooming shows the live tool and unzooming hands it back.
 */
export function NetworkToolSlot({ tabId, isVisible }: NetworkToolSlotProps) {
  const slotRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const slot = slotRef.current;
    if (!slot || !isVisible) return;
    const el = networkToolElement(tabId);
    if (el.parentNode !== slot) slot.appendChild(el);
    // Leaving the screen detaches the element only if this slot still holds
    // it; the panel stays mounted (it is portalled), just out of the document
    // until the next slot adopts it.
    return () => {
      if (el.parentNode === slot) slot.removeChild(el);
    };
  }, [tabId, isVisible]);

  return (
    <div
      ref={slotRef}
      className={`network-tool-slot${isVisible ? "" : " network-tool-slot--hidden"}`}
      data-testid={`network-tool-slot-${tabId}`}
    />
  );
}
