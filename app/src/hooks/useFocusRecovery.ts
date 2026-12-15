import { useEffect } from "react";
import { installFocusRecovery } from "@/services/focusRecovery";
import { installInputModality } from "@/services/inputModality";

/**
 * Keep keyboard focus off the page body when the focused element is removed
 * (#6593): closing a panel or tab, or hiding the sidebar, hands focus to the
 * closest sensible survivor. Also tracks the input modality, so the focus that
 * survivor gets after a pointer action draws no ring (#7498). Mounted once by
 * the app shell.
 */
export function useFocusRecovery(): void {
  useEffect(() => {
    const stopRecovery = installFocusRecovery();
    const stopModality = installInputModality();
    return () => {
      stopRecovery();
      stopModality();
    };
  }, []);
}
