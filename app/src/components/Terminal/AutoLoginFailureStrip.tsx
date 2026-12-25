import { useCallback, useMemo } from "react";
import { KeyRound, Pencil } from "lucide-react";
import { useAppStore } from "@/store/appStore";
import { dismissAutoLoginFailure, useAutoLoginFailure } from "@/store/autoLoginFailureStore";
import { Button, PANE_NOTICE_ICON_SIZE } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { t, tf } from "@/i18n/catalog";
import { clock } from "@/utils/clock";
import type { AutoLoginFailure } from "@/types/generated/AutoLoginFailure";
import type { ConnectionConfig } from "@/types/terminal";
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

/**
 * Where the strip's Edit connection opens: the saved connection of a direct
 * tab, or the saved agent definition of an agent-hosted one (#8761).
 */
export type AutoLoginEditTarget =
  | { kind: "connection"; connectionId: string }
  | { kind: "agent-definition"; agentId: string; definitionId: string };

function text(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

/**
 * The editor that fixes `config`'s auto-login, or `null` for an unsaved tab
 * (no Edit connection then). An agent-hosted tab edits the agent definition it
 * was opened from (#8761).
 */
export function autoLoginEditTarget(
  config: ConnectionConfig | undefined,
  connectionId: string | null
): AutoLoginEditTarget | null {
  if (config?.type === "remote-session") {
    const inner = (config.config ?? {}) as Record<string, unknown>;
    const agentId = text(inner, "agentId");
    const definitionId = text(inner, "definitionId");
    return agentId && definitionId ? { kind: "agent-definition", agentId, definitionId } : null;
  }
  return connectionId ? { kind: "connection", connectionId } : null;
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
 * session. An agent-hosted telnet tab shows the same strip (#8761); its Edit
 * connection opens the agent definition.
 */
export function AutoLoginFailureStrip({ tabId }: AutoLoginFailureStripProps) {
  const sessionId = useAppStore((s) => s.tabContent[tabId]?.sessionId ?? null);
  const connectionId = useAppStore((s) => s.tabContent[tabId]?.connectionId ?? null);
  const config = useAppStore((s) => s.tabContent[tabId]?.config);
  const openConnectionEditorTab = useAppStore((s) => s.openConnectionEditorTab);
  const openAgentDefinitionEditorTab = useAppStore((s) => s.openAgentDefinitionEditorTab);
  const failure = useAutoLoginFailure(sessionId);
  const copy = failure ? autoLoginFailureCopy(failure) : null;
  const reentry = useCredentialReentry({
    tabId,
    shown: failure?.reason === "rejected",
  });

  const edit = useMemo(() => autoLoginEditTarget(config, connectionId), [config, connectionId]);

  const handleEdit = useCallback(() => {
    if (!edit || !copy) return;
    const focus = { field: copy.field, nonce: clock.now() };
    if (edit.kind === "agent-definition") {
      openAgentDefinitionEditorTab(edit.agentId, edit.definitionId, undefined, focus);
    } else {
      openConnectionEditorTab(edit.connectionId, undefined, focus);
    }
  }, [edit, copy, openConnectionEditorTab, openAgentDefinitionEditorTab]);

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
        reentry.openButton || edit ? (
          <>
            {reentry.openButton}
            {edit && (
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
