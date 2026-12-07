import { useEffect } from "react";
import { installFocusRecovery } from "@/services/focusRecovery";

/**
 * Keep keyboard focus off the page body when the focused element is removed
 * (#6593): closing a panel or tab, or hiding the sidebar, hands focus to the
 * closest sensible survivor. Mounted once by the app shell.
 */
export function useFocusRecovery(): void {
  useEffect(() => installFocusRecovery(), []);
}
