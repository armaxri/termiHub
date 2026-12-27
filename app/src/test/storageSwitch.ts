import { act } from "react";

/** Test id of the one action under the storage cards that starts a switch (#9432). */
export const STORAGE_SWITCH_BUTTON = "storage-mode-switch-btn";

/**
 * Switch Settings ▸ Passwords to a storage card the way a user does (#9432):
 * pick the card, which has no side effect of its own, then press the
 * "Switch to …" button under the cards, which starts the switch flow.
 */
export async function switchStorageTo(root: ParentNode, cardTestId: string): Promise<void> {
  const card = root.querySelector<HTMLElement>(`[data-testid="${cardTestId}"]`);
  if (!card) throw new Error(`no storage card ${cardTestId}`);
  await act(async () => {
    card.click();
  });
  const button = root.querySelector<HTMLElement>(`[data-testid="${STORAGE_SWITCH_BUTTON}"]`);
  if (!button) throw new Error(`no switch button after picking ${cardTestId}`);
  await act(async () => {
    button.click();
  });
}
