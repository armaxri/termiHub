import { useSyncExternalStore } from "react";
import {
  currentInputPauseReason,
  onInputPauseSourcesChange,
  type InputPauseReason,
} from "./inputReady";

/**
 * Why `tabId`'s terminal input is paused, or `null` when it takes input
 * (#9117): the one rule of {@link currentInputPauseReason}, kept live for a
 * component (the terminal menu's Paste).
 */
export function useInputPauseReason(tabId: string): InputPauseReason | null {
  return useSyncExternalStore(onInputPauseSourcesChange, () => currentInputPauseReason(tabId));
}
