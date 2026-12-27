import { toast } from "@/components/ui";
import type { RecoveryWarning } from "@/types/connection";
import { isStoreLocked, lockedStoreTitle, type LockedStore } from "@/utils/lockedStores";

/** What {@link refuseLockedCreate} reads from the store. */
export interface LockedCreateState {
  recoveryWarnings: RecoveryWarning[];
  setRecoveryDialogOpen: (open: boolean) => void;
}

/**
 * Refuse to start creating in a store a newer termiHub saved (#9368), before
 * the user fills in an editor whose save would only fail. Says why in a
 * Blocked toast whose link reopens the recovery dialog. Returns whether it
 * refused.
 *
 * Every way to create a connection, SSH tunnel, file server or workspace opens
 * its editor, so the editor openers are the one place this check sits.
 */
export function refuseLockedCreate(state: LockedCreateState, store: LockedStore): boolean {
  if (!isStoreLocked(state.recoveryWarnings, store)) return false;
  toast.warning(lockedStoreTitle([store]), {
    description: "Get the latest version to add more.",
    glyph: "blocked",
    link: {
      label: "What happened?",
      onClick: () => state.setRecoveryDialogOpen(true),
      testId: "locked-create-details",
    },
    testId: "locked-create-refused",
  });
  return true;
}
