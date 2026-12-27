import { useMemo } from "react";
import { useAppStore } from "@/store/appStore";
import { lockedStores, type LockedStore } from "@/utils/lockedStores";

/**
 * The stores a newer termiHub wrote (#9368), from the recovery warnings the
 * app keeps for the whole run, so they stay known after the dialog closes.
 */
export function useLockedStores(): LockedStore[] {
  const warnings = useAppStore((s) => s.recoveryWarnings);
  return useMemo(() => lockedStores(warnings), [warnings]);
}
