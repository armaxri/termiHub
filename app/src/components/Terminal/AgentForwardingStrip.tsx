import { useEffect } from "react";
import { KeyRound } from "lucide-react";
import { useAppStore } from "@/store/appStore";
import {
  dismissSshAgentForwardingNotice,
  forwardsSshAgent,
  requestSshAgentForwarding,
  useNoLocalAgentNotice,
} from "@/store/sshAgentForwardingStore";
import { Button, PANE_NOTICE_ICON_SIZE } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { t } from "@/i18n/catalog";
import { fireAndForget } from "@/utils/frontendLog";
import { openSshAgentSetupTab } from "@/utils/sshAgentSetup";
import { TerminalPaneNotice } from "./TerminalPaneNotice";
import "./TerminalDisconnectOverlay.css";

interface AgentForwardingStripProps {
  tabId: string;
}

/**
 * The "agent forwarding is on, but no SSH agent is running" strip of an SSH
 * tab (#6966). Forwarding is skipped when this computer runs no SSH agent, and
 * the user's onward `ssh` on the host then fails with `Permission denied
 * (publickey)` and nothing pointing at the cause. This strip, pinned to the
 * top of the pane like the session-end strip, says so once per session and
 * offers **Set up SSH agent**. The session runs on; dismissing it hides it for
 * the rest of the session.
 */
export function AgentForwardingStrip({ tabId }: AgentForwardingStripProps) {
  const sessionId = useAppStore((s) => s.tabContent[tabId]?.sessionId ?? null);
  const forwards = useAppStore((s) => forwardsSshAgent(s.tabContent[tabId]?.config));
  const addTab = useAppStore((s) => s.addTab);
  const show = useNoLocalAgentNotice(forwards ? sessionId : null);

  useEffect(() => {
    if (forwards && sessionId) requestSshAgentForwarding(sessionId);
  }, [forwards, sessionId]);

  if (!show || !sessionId) return null;

  return (
    <TerminalPaneNotice
      variant="agent-forwarding-no-agent"
      tone="warning"
      onDismiss={() => dismissSshAgentForwardingNotice(sessionId)}
      dismissLabel={t("terminal.agentForwarding.dismiss")}
      data-testid="agent-forwarding-strip"
      dismissTestId="agent-forwarding-dismiss-btn"
      icon={<KeyRound size={PANE_NOTICE_ICON_SIZE} />}
      heading={t("terminal.agentForwarding.heading")}
      subheading={t("terminal.agentForwarding.detail")}
      announce="polite"
      // The shell is live and the user may be typing in it: keep focus.
      autoFocusPrimaryAction={false}
      actions={
        <Button
          variant="secondary"
          size="sm"
          icon={<KeyRound size={ICON_SIZE.sm} />}
          onClick={() =>
            fireAndForget(openSshAgentSetupTab(addTab), "open the SSH agent setup tab")
          }
          data-testid="agent-forwarding-setup-btn"
        >
          {t("terminal.agentForwarding.setUp")}
        </Button>
      }
    />
  );
}
