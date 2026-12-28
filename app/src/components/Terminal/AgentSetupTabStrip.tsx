import { useCallback, useEffect, useId, useState } from "react";
import { RefreshCw, RotateCcw, type LucideIcon } from "lucide-react";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { useAppStore } from "@/store/appStore";
import { useProjectedAgents } from "@/store/useProjectedAgents";
import { revealAgentRow, useConnectAgent } from "@/hooks/useConnectAgent";
import { connectionStateWord, connectionVerb } from "@/utils/connectionStateCopy";
import { AgentSetupDialog } from "@/components/Sidebar/AgentSetupDialog";
import {
  agentRowPresentation,
  type AgentRowPresentation,
} from "@/components/Sidebar/AgentNode/agentRowPresentation";
import { getComposedLayout } from "@/store/layoutHelpers";
import { useAgentSetupStatus, type AgentSetupTab } from "@/store/agentSetupStatus";
import { findLeafByTab } from "@/utils/panelTree";
import { Button, PANE_NOTICE_ICON_SIZE, type PaneNoticeTone, Disclosure } from "@/components/ui";
import type { TerminalExitInfo } from "@/types/terminal";
import type { TabStatus } from "@/utils/tabStatus";
import { t, tf } from "@/i18n/catalog";
import { setupFailureView, type SetupFailureView } from "@/components/Sidebar/agentSetupProgress";
import { TerminalPaneNotice } from "./TerminalPaneNotice";
import { ICON_SIZE } from "@/components/ui/iconSize";
import {
  SETUP_OUTCOME_HEADINGS,
  SETUP_OUTCOME_ICONS,
  SETUP_OUTCOME_TONES,
} from "./agentSetupOutcomeIcons";
import { quoteName } from "@/utils/joinWords";
import "./TerminalDisconnectOverlay.css";

/**
 * How a setup tab's run ended, as its strip says it (#5865):
 * - `installed` — the POSIX script exited 0, or the backend found the uploaded
 *   agent running on a Windows host (#5992);
 * - `failed` — the backend reported a failure, or the POSIX script exited
 *   non-zero; `failure` says it in the setup dialog's plain words when the
 *   backend named its kind (#7881);
 * - `cancelled` — the user cancelled the setup;
 * - `checking` — the Windows tab's shell ended and the backend is still
 *   checking the host;
 * - `unknown` — that check could not tell.
 */
export type AgentSetupTabNotice =
  | { kind: "installed" }
  | { kind: "failed"; reason: string; failure?: SetupFailureView }
  | { kind: "cancelled" }
  | { kind: "checking" }
  | { kind: "unknown"; reason: string };

/**
 * What the POSIX setup script's own exit codes say (`agent_setup_posix.rs`):
 * a failure that kept the previous agent, and one after the new one was in
 * place (#5999).
 */
const SCRIPT_EXIT_REASONS: Record<number, string> = {
  10: "The new agent was not installed. The previous agent is still in place and starts.",
};

/**
 * The notice a setup tab shows, or `null` while the setup still runs, for a
 * tab that is no setup tab, and once the user dismissed it. `exit` is the
 * tab's session exit, when its session ended.
 *
 * The outcome comes from signals, never from reading the output: the backend's
 * progress events and, on POSIX only, the exit code of the shell the setup
 * script replaced (`exec sh setup.sh`). A Windows exit code is never read: the
 * server reports 0 for a failed setup too (#5992). A POSIX exit without a code
 * (a dropped link) says nothing about the setup, so the plain session-end strip
 * handles it.
 */
export function agentSetupTabNotice(
  tab: AgentSetupTab | undefined,
  exit: TerminalExitInfo | undefined
): AgentSetupTabNotice | null {
  if (!tab || tab.dismissed) return null;
  switch (tab.progress.kind) {
    case "installed":
      return { kind: "installed" };
    case "failed": {
      const { message, failureKind } = tab.progress;
      // A kind that says more than "other" gets the dialog's words (#7881).
      return failureKind && failureKind !== "other"
        ? { kind: "failed", reason: message, failure: setupFailureView(failureKind, message) }
        : { kind: "failed", reason: message };
    }
    case "unknown":
      return { kind: "unknown", reason: tab.progress.message };
    case "cancelled":
      return { kind: "cancelled" };
    case "running":
      break;
  }
  if (!exit) return null;
  if (!tab.reportsExit) return { kind: "checking" };
  if (exit.code === null) return null;
  if (exit.code === 0) return { kind: "installed" };
  const reason =
    SCRIPT_EXIT_REASONS[exit.code] ?? `The setup script exited with code ${exit.code}.`;
  return { kind: "failed", reason };
}

/** How a setup tab's setup ended; `null` while it runs or when nothing is known. */
export type AgentSetupOutcome = AgentSetupTabNotice["kind"];

/**
 * A setup tab's outcome (#5992), also after the user dismissed its strip: the
 * one source for the tab's icon (#5980), its label and the SSH chip.
 */
export function agentSetupTabOutcome(
  tab: AgentSetupTab | undefined,
  exit: TerminalExitInfo | undefined
): AgentSetupOutcome | null {
  if (!tab) return null;
  return agentSetupTabNotice({ ...tab, dismissed: false }, exit)?.kind ?? null;
}

/**
 * The tab status each outcome shows: only a confirmed install is `finished`.
 * A failed setup is `failed` and a cancelled one `cancelled` (#8282), so the
 * tab's mark draws the icon its notice draws (`SETUP_OUTCOME_ICONS`).
 */
export const OUTCOME_STATUS: Record<AgentSetupOutcome, TabStatus> = {
  installed: "finished",
  failed: "failed",
  cancelled: "cancelled",
  checking: "checking",
  unknown: "unknown",
};

/**
 * The name of a setup tab's mark when its status word would not say it
 * (#8282): a failed setup reads "Agent setup failed", not "Connection
 * failed", also while its shell is still open (#8285). `undefined` keeps the
 * status's own word.
 */
export function setupOutcomeMarkLabel(
  tab: AgentSetupTab | undefined,
  exit: TerminalExitInfo | undefined,
  status: TabStatus | undefined
): string | undefined {
  const outcome = agentSetupTabOutcome(tab, exit);
  return outcome === "failed" && status === "failed" ? SETUP_OUTCOME_HEADINGS.failed : undefined;
}

/**
 * The outcomes a setup tab's mark shows as soon as they are known, while its
 * shell is still open (#8285): a download or upload failure and a cancel leave
 * the shell running, and the strip already says the outcome.
 */
const OPEN_SHELL_OUTCOMES: ReadonlySet<AgentSetupOutcome> = new Set(["failed", "cancelled"]);

/**
 * A setup tab's status comes from its outcome (#5980), never from the exit
 * code alone: Windows reports 0 for a failed setup too (#5992). A failed or
 * cancelled setup shows its outcome at once, also while its shell is open
 * (#8285); an installed, checking or unknown one only once the shell ended.
 * A setup without an outcome (a dropped POSIX link) and any other tab keep
 * their status.
 */
export function withSetupOutcome(
  status: TabStatus,
  tab: AgentSetupTab | undefined,
  exit: TerminalExitInfo | undefined,
  agentState?: string
): TabStatus {
  const outcome = agentSetupTabOutcome(tab, exit);
  if (status !== "disconnected" && status !== "exited") {
    return outcome && OPEN_SHELL_OUTCOMES.has(outcome) ? OUTCOME_STATUS[outcome] : status;
  }
  // An installed agent that is (re)connecting spins like its strip and its
  // sidebar row (#7622), instead of keeping the green "finished" check.
  if (outcome === "installed" && (agentState === "connecting" || agentState === "reconnecting")) {
    return "connecting";
  }
  return outcome ? OUTCOME_STATUS[outcome] : status;
}

const TONES: Record<AgentSetupTabNotice["kind"], PaneNoticeTone> = {
  installed: "neutral",
  failed: "error",
  cancelled: "neutral",
  checking: "neutral",
  unknown: "neutral",
};

const HEADINGS = SETUP_OUTCOME_HEADINGS;

const ICONS: Record<AgentSetupTabNotice["kind"], LucideIcon> = SETUP_OUTCOME_ICONS;

const SCROLLBACK_KEPT = t("drop.overlay.scrollbackKept");

/** The agent's connection state, as far as the strip's line tells it apart. */
type AgentLinkState = "connected" | "connecting" | "reconnecting" | "idle";

/**
 * How an installed agent's strip reads its reachability (#7546): from the
 * agent's sidebar row presentation, so the strip, the row's dot and the status
 * bar never disagree. Only an agent that is up, or freshly installed and not
 * connected yet, keeps the green check; one that is (re)connecting or whose
 * connection failed reads amber.
 */
function installedIcon(row: AgentRowPresentation | undefined): {
  Icon: LucideIcon;
  tone: "success" | "warning";
} {
  switch (row?.tone) {
    case "connecting":
      return { Icon: RefreshCw, tone: "warning" };
    case "disconnected":
      return { Icon: MEANING_ICONS.warning, tone: "warning" };
    default:
      return { Icon: SETUP_OUTCOME_ICONS.installed, tone: "success" };
  }
}

/**
 * The strip's heading. An installed agent that is (re)connecting or whose
 * connection failed names that state beside "Agent installed" (#7622), so the
 * strongest text on the strip does not read as plain success.
 */
function headingFor(
  notice: AgentSetupTabNotice,
  link: AgentLinkState,
  row: AgentRowPresentation | undefined
): string {
  if (notice.kind === "failed" && notice.failure) return notice.failure.title;
  if (notice.kind !== "installed") return HEADINGS[notice.kind];
  if (link === "connecting" || link === "reconnecting") {
    return tf("agentSetup.strip.installedState", { state: connectionStateWord(link) });
  }
  if (row?.tone === "disconnected") {
    return tf("agentSetup.strip.installedState", { state: row.label });
  }
  return HEADINGS.installed;
}

/**
 * The strip's line under the heading. An installed agent's next step is the
 * strip's own Connect (#7249), so the line no longer sends the user to the
 * sidebar; an agent already up needs no connect, and one on its way up says
 * so in the shared state word (#7326) instead of "ready to connect".
 */
function subheadingFor(
  notice: AgentSetupTabNotice,
  agentName: string,
  link: AgentLinkState,
  row: AgentRowPresentation | undefined
): string {
  switch (notice.kind) {
    case "installed":
      if (link === "connecting" || link === "reconnecting") {
        const state = connectionStateWord(link);
        return tf("agentSetup.strip.agentState", { agent: agentName, state });
      }
      // A connection that failed reads as the agent's row does (#7546).
      if (row?.tone === "disconnected") {
        return tf("agentSetup.strip.agentState", { agent: agentName, state: row.label });
      }
      // Nothing dropped here, so no "Scrollback is kept." (#7454).
      return link === "connected"
        ? `${quoteName(agentName)} is connected.`
        : `${quoteName(agentName)} is ready to connect.`;
    case "failed":
      // The one next step the setup dialog would give (#7881).
      if (notice.failure) return `${notice.failure.nextStep} ${SCROLLBACK_KEPT}`;
      return `The output below says what went wrong. ${SCROLLBACK_KEPT}`;
    case "cancelled":
      return `Nothing more runs in this tab. ${SCROLLBACK_KEPT}`;
    case "checking":
      return "The setup ended. termiHub is checking whether the agent was installed.";
    case "unknown":
      return `Check the output below. ${SCROLLBACK_KEPT}`;
  }
}

interface AgentSetupTabStripProps {
  tabId: string;
  /** The notice to show (from {@link agentSetupTabNotice}). */
  notice: AgentSetupTabNotice;
  /** Whether the tab's session ended (its shell is gone). */
  exited: boolean;
  /** Whether this tab is the visible one: only then is focus moved to the primary action. */
  isActive?: boolean;
}

/**
 * The finished state of an agent setup tab (#5865): the session-end strip of
 * #5908 at the top of the pane, saying whether the agent was installed, the
 * setup failed or was cancelled, with **Close tab**. A setup that failed, was
 * cancelled or has an unknown outcome offers **Set up again** as the primary
 * action (#7326): it opens the agent's setup dialog on the choices of the last
 * run, and the tab with the output that says what went wrong stays. An installed agent that
 * is not connected yet offers **Connect** as the primary action (#7249): it
 * connects the agent like its row's Connect, and once it connected closes the
 * setup tab and shows the agent's row. The tab is never closed on its own,
 * not even on success: the output says which version went where, and a tab
 * vanishing under the user is a surprise. The strip is the pane's
 * only toast keep-clear zone.
 *
 * The strip has no dismiss "x" (#9057): it is the tab's outcome and stays
 * until the tab closes, so the only close control is **Close tab** (plain
 * text, like the plugin-exit strip's) and the tab's own "x" never has a
 * look-alike under it. Close tab is the primary only while something is left
 * to decide; once the agent is installed there is not, so it is secondary.
 */
export function AgentSetupTabStrip({
  tabId,
  notice,
  exited,
  isActive = false,
}: AgentSetupTabStripProps) {
  const reasonId = useId();
  const tab = useAgentSetupStatus((s) => s.tabs[tabId]);
  const markAgentFailed = useAgentSetupStatus((s) => s.markFailed);
  const closeTab = useAppStore((s) => s.closeTab);
  const agentId = tab?.agentId;
  const agentName = tab?.agentName ?? "";
  const connectAgent = useConnectAgent();
  const { remoteAgents } = useProjectedAgents();
  const agent = agentId ? remoteAgents.find((a) => a.id === agentId) : undefined;
  const link: AgentLinkState =
    agent?.connectionState === "connected" ||
    agent?.connectionState === "connecting" ||
    agent?.connectionState === "reconnecting"
      ? agent.connectionState
      : "idle";
  const setupPhase = useAgentSetupStatus((s) => (agentId ? s.phases[agentId] : undefined));
  const setupRunning = setupPhase === "installing";
  // The agent's sidebar row presentation: the one reachability source (#7546).
  const row = agent
    ? agentRowPresentation(
        agent.connectionState ?? "disconnected",
        !!agent.lastError,
        false,
        setupPhase
      )
    : undefined;
  // Mounted from the first Set up again on, so a setup started from it keeps
  // its dialog's report after the dialog closed.
  const [setupDialog, setSetupDialog] = useState<"unopened" | "open" | "closed">("unopened");
  // Connect only for an installed agent that still exists and is not up (or
  // coming up) already.
  const offerConnect = notice.kind === "installed" && agent !== undefined && link === "idle";
  // The retry the agent's row has (#7326), for a setup that did not install
  // (or cannot say). Not while another setup of the agent runs.
  const offerSetupAgain =
    (notice.kind === "failed" || notice.kind === "cancelled" || notice.kind === "unknown") &&
    agent !== undefined &&
    !setupRunning;

  // A script that failed must not leave the agent row reading as freshly
  // installed: its row says the setup failed (#9168). A failure the progress
  // events reported is already on the row.
  const failedReason = notice.kind === "failed" ? notice.reason : null;
  useEffect(() => {
    if (failedReason === null || !agentId) return;
    if (useAgentSetupStatus.getState().phases[agentId] === "installed") {
      markAgentFailed(agentId, { message: failedReason });
    }
  }, [failedReason, agentId, markAgentFailed]);

  const handleClose = useCallback(() => {
    const leaf = findLeafByTab(getComposedLayout(useAppStore.getState()).rootPanel, tabId);
    if (leaf) closeTab(tabId, leaf.id);
  }, [tabId, closeTab]);

  // The same connect as the agent's Connect elsewhere: it asks for what it
  // needs and toasts a failure. Only a connect that succeeded closes the tab,
  // so a failed one keeps the setup output in view.
  const handleConnect = useCallback(async () => {
    if (!agentId) return;
    if (!(await connectAgent(agentId))) return;
    handleClose();
    revealAgentRow(agentId);
  }, [agentId, connectAgent, handleClose]);

  // The strip's one next step, ahead of Close tab: Connect for an installed
  // agent, Set up again for a setup that did not install. Never both.
  const nextStep = offerConnect
    ? {
        label: connectionVerb("connect"),
        icon: <MEANING_ICONS.connect size={ICON_SIZE.sm} />,
        onClick: handleConnect,
        testId: "agent-setup-tab-connect-btn",
      }
    : offerSetupAgain
      ? {
          label: t("agentSetup.strip.setUpAgain"),
          icon: <RotateCcw size={ICON_SIZE.sm} />,
          onClick: () => setSetupDialog("open"),
          testId: "agent-setup-tab-again-btn",
        }
      : null;
  // Close tab resolves the strip only while something is left to decide: an
  // installed agent needs nothing more, so it stays secondary (#9057).
  const closeIsPrimary = !nextStep && notice.kind !== "installed";

  const heading = headingFor(notice, link, row);
  const reason = "reason" in notice ? notice.reason : "";
  // A failure in plain words keeps the raw text behind Details (#7881).
  const failure = notice.kind === "failed" ? notice.failure : undefined;
  const announcement = failure
    ? `${heading}. ${failure.nextStep}`
    : reason
      ? `${heading}. ${reason}`
      : undefined;
  const installed = notice.kind === "installed" ? installedIcon(row) : undefined;
  const Icon = installed?.Icon ?? ICONS[notice.kind];
  const iconTone = installed?.tone ?? SETUP_OUTCOME_TONES[notice.kind];

  return (
    <TerminalPaneNotice
      variant={`agent-setup-${notice.kind}`}
      tone={TONES[notice.kind]}
      data-testid="terminal-disconnect-overlay"
      bodyTestId="agent-setup-tab-strip"
      icon={<Icon size={PANE_NOTICE_ICON_SIZE} data-reachability={row?.tone} />}
      iconTone={iconTone}
      heading={heading}
      subheading={subheadingFor(notice, agentName, link, row)}
      announce={notice.kind === "failed" ? "assertive" : "polite"}
      announcement={announcement}
      describedBy={reason && !failure ? reasonId : undefined}
      // A live shell (a failure before the setup ran) keeps its
      // focus: the user may be typing in it.
      autoFocusPrimaryAction={isActive && exited && (nextStep !== null || closeIsPrimary)}
      actions={
        <>
          {nextStep && (
            <Button
              variant="primary"
              size="sm"
              icon={nextStep.icon}
              onClick={nextStep.onClick}
              data-primary-action
              data-testid={nextStep.testId}
            >
              {nextStep.label}
            </Button>
          )}
          <Button
            variant={closeIsPrimary ? "primary" : "secondary"}
            size="sm"
            onClick={handleClose}
            data-testid="agent-setup-tab-close-btn"
          >
            Close tab
          </Button>
        </>
      }
    >
      {reason && failure && (
        <Disclosure
          className="terminal-disconnect-overlay__details"
          data-testid="agent-setup-tab-reason-details"
          summary="Details"
        >
          <pre className="terminal-disconnect-overlay__details-text">{reason}</pre>
        </Disclosure>
      )}
      {reason && !failure && (
        // The cause as a line of the notice, as every session-end strip says
        // it (#8496), not a second tinted box inside the strip (#9718).
        <p
          id={reasonId}
          className="terminal-disconnect-overlay__reason"
          data-testid="agent-setup-tab-reason"
        >
          {reason}
        </p>
      )}
      {agent && setupDialog !== "unopened" && (
        <AgentSetupDialog
          open={setupDialog === "open"}
          onOpenChange={(open) => setSetupDialog(open ? "open" : "closed")}
          agent={agent}
        />
      )}
    </TerminalPaneNotice>
  );
}
