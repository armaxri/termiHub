import { useCallback } from "react";
import { KeyRound, Pencil } from "lucide-react";
import { useAppStore } from "@/store/appStore";
import { dismissAutoLoginFailure, useAutoLoginFailure } from "@/store/autoLoginFailureStore";
import { Button, PANE_NOTICE_ICON_SIZE } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { t, tf } from "@/i18n/catalog";
import { clock } from "@/utils/clock";
import type { AutoLoginFailure } from "@/types/generated/AutoLoginFailure";
import { useCredentialReentry } from "./CredentialReentry";
import { TerminalPaneNotice } from "./TerminalPaneNotice";
import "./TerminalDisconnectOverlay.css";

interface AutoLoginFailureStripProps {
  tabId: string;
}

/** The text and the connection field the strip's Edit connection focuses. */
interface AutoLoginFailureCopy {
  heading: string;
  detail: string;
  /** The last line the device printed, for a timeout. */
  lastOutput: string | null;
  /** The telnet settings field to focus in the connection editor. */
  field: "password" | "loginPrompt" | "passwordPrompt";
}

/** The strip's copy for a failed auto-login (#8752). */
export function autoLoginFailureCopy(failure: AutoLoginFailure): AutoLoginFailureCopy {
  const lastOutput = failure.lastOutput
    ? tf("terminal.autoLogin.lastOutput", { line: failure.lastOutput })
    : null;
  const seconds = failure.timeoutSecs;
  switch (failure.reason) {
    case "rejected":
      return {
        heading: t("terminal.autoLogin.rejected.heading"),
        detail: t("terminal.autoLogin.rejected.detail"),
        lastOutput: null,
        field: "password",
      };
    case "noLoginPrompt":
      return {
        heading: tf("terminal.autoLogin.noLoginPrompt.heading", { seconds }),
        detail: t("terminal.autoLogin.timedOut.detail"),
        lastOutput,
        field: "loginPrompt",
      };
    case "noPasswordPrompt":
      return {
        heading: tf("terminal.autoLogin.noPasswordPrompt.heading", { seconds }),
        detail: t("terminal.autoLogin.timedOut.detail"),
        lastOutput,
        field: "passwordPrompt",
      };
  }
}

/**
 * The "auto-login was rejected / stopped" strip of a telnet tab (#8752).
 *
 * Telnet auto-login types the saved user name and password when the device's
 * prompts appear. When the device asks for the login again after the password
 * went out, or a prompt never appears, auto-login stops and the session stays
 * open for a manual sign-in. This strip, pinned to the top of the pane like
 * the other session strips, says what happened. A rejection offers
 * **Update credentials** (the shared re-entry form, which reconnects and can
 * save the new password) and **Edit connection** on the password; a timeout
 * offers **Edit connection** on the prompt pattern that did not match, and
 * shows the last line the device printed. Dismissing hides it for the
 * session.
 */
export function AutoLoginFailureStrip({ tabId }: AutoLoginFailureStripProps) {
  const sessionId = useAppStore((s) => s.tabContent[tabId]?.sessionId ?? null);
  const connectionId = useAppStore((s) => s.tabContent[tabId]?.connectionId ?? null);
  const openConnectionEditorTab = useAppStore((s) => s.openConnectionEditorTab);
  const failure = useAutoLoginFailure(sessionId);
  const copy = failure ? autoLoginFailureCopy(failure) : null;
  const reentry = useCredentialReentry({
    tabId,
    shown: failure?.reason === "rejected",
  });

  const handleEdit = useCallback(() => {
    if (!connectionId || !copy) return;
    openConnectionEditorTab(connectionId, undefined, { field: copy.field, nonce: clock.now() });
  }, [connectionId, copy, openConnectionEditorTab]);

  if (!failure || !copy || !sessionId) return null;

  return (
    <TerminalPaneNotice
      variant="auto-login-failure"
      tone="warning"
      onDismiss={() => dismissAutoLoginFailure(sessionId)}
      dismissLabel={t("terminal.autoLogin.dismiss")}
      data-testid="auto-login-failure-strip"
      dismissTestId="auto-login-failure-dismiss-btn"
      icon={<KeyRound size={PANE_NOTICE_ICON_SIZE} />}
      heading={copy.heading}
      subheading={copy.lastOutput ? `${copy.detail} ${copy.lastOutput}` : copy.detail}
      announce="polite"
      // The session is live and the user may sign in by hand: keep focus.
      autoFocusPrimaryAction={false}
      actions={
        reentry.openButton || connectionId ? (
          <>
            {reentry.openButton}
            {connectionId && (
              <Button
                variant="secondary"
                size="sm"
                icon={<Pencil size={ICON_SIZE.sm} />}
                onClick={handleEdit}
                data-testid="auto-login-failure-edit-btn"
              >
                {t("terminal.autoLogin.editConnection")}
              </Button>
            )}
          </>
        ) : undefined
      }
    >
      {reentry.form}
    </TerminalPaneNotice>
  );
}
