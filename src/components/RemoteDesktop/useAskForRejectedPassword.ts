/**
 * Ask for the password when a remote-desktop server rejects a connect that
 * carried none (#6566).
 *
 * A saved VNC/RDP connection without "Save password" connects without one, as
 * a VNC server may need no password at all. When the server does need one, the
 * rejection used to end the tab on a failure screen: the user was never asked.
 * Now the password prompt opens once, as it does on a first connect, and its
 * answer reconnects the tab. Its Save box is held until that connect succeeds
 * (#5197), so a typo is never stored.
 *
 * A rejected password the user did enter is not asked for again here: the
 * failure screen's inline re-entry (#6481) covers it, and asking again would
 * loop on a wrong stored password.
 *
 * Only VNC asks. Its authentication is the password alone, so the prompt is
 * the whole fix. An RDP logon can be rejected for its user name or domain as
 * well: its failure screen focuses "Update credentials", which edits all three,
 * and a password-only prompt on top would take that focus away (#6481).
 */
import { useEffect, useRef } from "react";
import { useAppStore } from "@/store/appStore";
import { activeTreeTabs } from "@/store/layoutSelectors";
import type { ConnectionErrorKind } from "@/utils/connectionErrorHints";
import { passwordReentryTarget, reconnectGraphicalWithPassword } from "@/utils/passwordReentry";
import { frontendLog } from "@/utils/frontendLog";
import { errorMessage } from "@/utils/errorMessage";

function sentPassword(settings: Record<string, unknown>): boolean {
  const value = settings.password;
  return typeof value === "string" && value.length > 0;
}

/**
 * While tab `tabId` shows an auth failure (`errorKind === "auth"`) of a
 * connect that sent no password, ask for it once and `reconnect` with it.
 */
export function useAskForRejectedPassword(
  tabId: string,
  errorKind: ConnectionErrorKind,
  reconnect: () => void
): void {
  // Asked once per tab: a cancel leaves the failure screen and its re-entry.
  const askedRef = useRef(false);

  useEffect(() => {
    if (errorKind !== "auth" || askedRef.current) return;
    const store = useAppStore.getState();
    const tab = activeTreeTabs(store).find((t) => t.id === tabId);
    if (!tab || tab.config.type !== "vnc") return;
    if (sentPassword((tab.config.config ?? {}) as Record<string, unknown>)) return;
    const target = passwordReentryTarget(tab.config, tab.connectionId, true);
    if (!target) return;

    askedRef.current = true;
    const transport = store.connectionTypes.find((t) => t.typeId === tab.config.type)?.displayName;
    const controller = new AbortController();
    let answered = false;
    store
      .requestPassword(target.host, target.username, "", "password", {
        label: tab.title,
        signal: controller.signal,
        ...(transport ? { transport } : {}),
        // Save writes the connection's own entry; without one there is none.
        ...(target.credentialId === null ? { allowSave: false } : {}),
      })
      .then(
        (answer) => {
          answered = true;
          if (answer === null) return;
          void reconnectGraphicalWithPassword(
            tabId,
            target,
            { secret: answer.password, save: answer.shouldSave },
            reconnect
          );
        },
        (err: unknown) => {
          answered = true;
          if (!controller.signal.aborted) {
            frontendLog("remote_desktop", `password prompt failed: ${errorMessage(err)}`);
          }
        }
      );

    return () => {
      // The tab closed, remounted or left the failure before an answer: take
      // the prompt down, and let a remount ask again.
      if (answered) return;
      controller.abort();
      askedRef.current = false;
    };
  }, [tabId, errorKind, reconnect]);
}
