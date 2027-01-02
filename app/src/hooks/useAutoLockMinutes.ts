import { useSyncExternalStore } from "react";
import { DEFAULT_CREDENTIAL_AUTO_LOCK_MINUTES } from "@/components/Settings/settingDefaultRules";
import { currentSettingsView, onSettingsView } from "@/store/settingsBridge";

/** The stored timeout, or the default when it was never changed. */
function readAutoLockMinutes(): number {
  return currentSettingsView().credentialAutoLockMinutes ?? DEFAULT_CREDENTIAL_AUTO_LOCK_MINUTES;
}

/**
 * The master-password auto-lock timeout in minutes, `0` when it is off
 * (#10128). The one read of the setting for the copy that says when the
 * master password is asked again: the status-bar chip's menu, the unlock
 * dialog, the storage chooser and the editors' save help. It follows the
 * projected settings view the app already subscribes to, and starts no
 * subscription of its own.
 */
export function useAutoLockMinutes(): number {
  return useSyncExternalStore(onSettingsView, readAutoLockMinutes);
}
