/**
 * Store actions behind the shared connect-failure buttons (#5377) for tabs
 * that are not handed their panel id (remote-desktop and file-browser tabs).
 */
import { useAppStore } from "@/store/appStore";
import { getLayoutRenderTree } from "@/store/layoutSelectors";
import {
  editFieldsForFailure,
  type BackendFamily,
  type ConnectionErrorKind,
} from "@/utils/connectionErrorHints";
import type { ConnectionEditorFocusRequest } from "@/types/terminal";
import { findLeafByTab } from "@/utils/panelTree";
import { clock } from "@/utils/clock";

/** Close `tabId` in whichever panel of the active group holds it. */
export function closeTabById(tabId: string): void {
  const leaf = findLeafByTab(getLayoutRenderTree(), tabId);
  if (leaf) useAppStore.getState().closeTab(tabId, leaf.id);
}

/**
 * The editor focus request for a failure of `kind` on a `family` connection:
 * the field that most likely needs fixing (#5183, #6589), with the keys to try
 * when the form does not show it.
 */
export function focusRequestForFailure(
  kind: ConnectionErrorKind,
  family: BackendFamily
): ConnectionEditorFocusRequest {
  const [field, ...alternates] = editFieldsForFailure(kind, family);
  return {
    field: field ?? "host",
    ...(alternates.length > 0 ? { alternates } : {}),
    nonce: clock.now(),
  };
}

/**
 * Open the saved connection's editor on the field that most likely needs
 * fixing for this failure (#5183, #6589).
 */
export function editConnectionForFailure(
  connectionId: string,
  kind: ConnectionErrorKind,
  family: BackendFamily = "unknown"
): void {
  useAppStore
    .getState()
    .openConnectionEditorTab(connectionId, undefined, focusRequestForFailure(kind, family));
}
