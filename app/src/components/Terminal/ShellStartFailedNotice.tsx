import { useId } from "react";
import { RotateCcw, Settings } from "lucide-react";
import { MEANING_ICONS, MEANING_TONE_CLASS } from "@/utils/meaningIcons";
import {
  agentDefinitionIdForTabId,
  connectionIdentityForTabId,
  savedConnectionIdForTabId,
  useAppStore,
} from "@/store/appStore";
import { DEFAULT_SHELL_ANCHOR } from "@/components/Settings/settingsAnchors";
import { Button, PANE_NOTICE_ICON_SIZE } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { t } from "@/i18n/catalog";
import { ConnectFailureCause } from "./ConnectFailure";
import { TerminalFailureActions } from "./TerminalFailureActions";
import { TerminalPaneNotice } from "./TerminalPaneNotice";
import { sessionEndActionLabel, sessionEndEnterHint, type SessionEndNotice } from "./dropCopy";
import {
  shellStartEditFields,
  shellStartFailureHint,
  shellStartFixInSettings,
} from "./shellStartFailure";

/** The scrollback stays readable around the notice (#5831). */
const SCROLLBACK_KEPT = t("drop.overlay.scrollbackKept");
/** The root test id every session-end notice shares, as the harness finds it. */
const NOTICE_TESTID = "terminal-disconnect-overlay";
/** The session-end notices' dismiss control. */
const DISMISS_TESTID = "terminal-disconnect-dismiss-btn";
/** What the dismiss "x" does: the notice goes, the scrollback stays. */
const DISMISS_LABEL = t("terminal.notice.dismiss");

/** The action that opens Settings at Default shell (#8846). */
const CHANGE_DEFAULT_SHELL = t("drop.shellStart.changeDefaultShell");

/** Props for {@link ShellStartFailedNotice}. */
export interface ShellStartFailedNoticeProps {
  tabId: string;
  notice: SessionEndNotice;
  isActive: boolean;
  onRestart: () => void;
  onDismiss: () => void;
}

/**
 * A shell that exited right after it started (#8753): the failed strip, as
 * a shell that cannot be found before it spawns reads — "Couldn't start the
 * shell", a hint naming the program, and Edit connection (on the Shell
 * setting) first, with Restart secondary, since Restart fails the same way.
 * When the fix is the Default shell setting — an unsaved terminal, or the
 * default shell itself — "Change default shell" leads and opens Settings ▸
 * General at Default shell, as the connect screen's Open Settings does
 * (#8846). Restart leads only when neither applies. A shell on an agent whose
 * link is up reads the same (#9506): Edit connection opens the agent's saved
 * definition.
 */
export function ShellStartFailedNotice({
  tabId,
  notice,
  isActive,
  onRestart,
  onDismiss,
}: ShellStartFailedNoticeProps) {
  const errorTextId = useId();
  const identity = connectionIdentityForTabId(tabId);
  const sessionType = identity?.sessionType ?? "local";
  // A direct session edits its saved connection; one on an agent, the agent's
  // saved definition it was opened from (#9506).
  const canEdit = identity?.viaAgent
    ? identity.agentId !== undefined && agentDefinitionIdForTabId(tabId) !== undefined
    : savedConnectionIdForTabId(tabId) !== undefined;
  const hint = shellStartFailureHint(
    identity ?? { sessionType },
    canEdit,
    notice.startEndedClean === true
  );
  const fixInSettings = shellStartFixInSettings(
    identity ?? { sessionType, viaAgent: false },
    canEdit
  );
  const restartPrimary = !canEdit && !fixInSettings;
  return (
    <TerminalPaneNotice
      variant="failed"
      cause="exited"
      tone="error"
      onDismiss={onDismiss}
      dismissLabel={DISMISS_LABEL}
      data-testid={NOTICE_TESTID}
      dismissTestId={DISMISS_TESTID}
      icon={
        <MEANING_ICONS.failure
          className={MEANING_TONE_CLASS.failure}
          size={PANE_NOTICE_ICON_SIZE}
          data-testid="terminal-disconnect-icon-start-failed"
        />
      }
      heading={notice.heading}
      announce="assertive"
      announcement={`${notice.heading}. ${hint}`}
      describedBy={errorTextId}
      autoFocusPrimaryAction={isActive}
      subheading={[SCROLLBACK_KEPT, sessionEndEnterHint(notice.action)].join(" ")}
      actions={
        <TerminalFailureActions
          tabId={tabId}
          kind="other"
          editPrimary={canEdit && !fixInSettings}
          // A shell that would not start is fixed in its saved connection or
          // in Settings; an unsaved shell is not offered as a new one.
          offerEdit={canEdit}
          editFields={shellStartEditFields(sessionType, identity?.shellUser)}
          editAgentDefinition
          // Restart starts the process again, as the exited strip's does.
          lead={
            <>
              {fixInSettings && (
                <Button
                  variant="primary"
                  size="sm"
                  icon={<Settings size={ICON_SIZE.sm} />}
                  onClick={() =>
                    useAppStore
                      .getState()
                      .openSettingsTab({ category: "general", section: DEFAULT_SHELL_ANCHOR })
                  }
                  data-testid="terminal-disconnect-open-settings-btn"
                >
                  {CHANGE_DEFAULT_SHELL}
                </Button>
              )}
              <Button
                variant={restartPrimary ? "primary" : "secondary"}
                size="sm"
                icon={<RotateCcw size={ICON_SIZE.sm} />}
                onClick={onRestart}
                data-testid="terminal-disconnect-reconnect-btn"
                data-action={notice.action}
              >
                {sessionEndActionLabel(notice.action)}
              </Button>
            </>
          }
          testIds={{
            edit: "terminal-disconnect-edit-btn",
            networkStep: "terminal-disconnect-network-step-btn",
          }}
        />
      }
    >
      <ConnectFailureCause
        cause={{ kind: "other", message: notice.causeLine ?? "", hint: { text: hint } }}
        testId="terminal-disconnect-error-box"
        textId={errorTextId}
      />
    </TerminalPaneNotice>
  );
}
