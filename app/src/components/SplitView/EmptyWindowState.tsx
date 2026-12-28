import { useId, useMemo, useState } from "react";
import { AppWindow, Network, X } from "lucide-react";
import { useAppStore } from "@/store/appStore";
import { openUpdatesPage } from "@/components/UpdateNotification/openUpdatesPage";
import { useProjectedConnections } from "@/store/useProjectedConnections";
import { useProjectedSettings } from "@/store/useProjectedSettings";
import { useWindowInfo } from "@/hooks/useWindowInfo";
import {
  ActionKeyTooltip,
  Button,
  EmptyState,
  Shortcut,
  Tooltip,
  TruncatedText,
  toast,
} from "@/components/ui";
import { BackupRestoreDialog } from "@/components/Settings/BackupRestoreDialog";
import { openDoc } from "@/services/helpActions";
import { PRIVACY_DOC } from "@/services/helpLinks";
import { ConnectionIcon } from "@/utils/connectionIcons";
import { connectSavedConnection } from "@/utils/connectSavedConnection";
import { agentDefinitionLastUsed, pickRecentEntries } from "@/utils/recentConnections";
import { favoriteDetailsIconConfig } from "@/utils/connectionFavorites";
import { openAgentConnection } from "@/utils/openAgentConnection";
import { useConnectAgent } from "@/hooks/useConnectAgent";
import { useExperimentalFeatures } from "@/hooks/useExperimentalFeatures";
import { tf } from "@/i18n/catalog";
import { agentConnectionEntries } from "@/components/CommandPalette/paletteAgentEntries";
import { useAgentSources } from "@/components/CommandPalette/useAgentSources";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { productSentence } from "@/utils/productCopy";
import { useConnectionTypesList } from "@/utils/connectionTypeWords";
import { MIDDLE_TRUNCATION_TAIL_CHARS } from "@/utils/middleTruncation";
import { closePanelGuarded, closeTabGroupGuarded } from "@/utils/tabGroupCloseGuard";
import {
  groupRenderTree,
  useActiveTabGroupId,
  useLayoutRenderTree,
  useLayoutTabGroups,
} from "@/store/layoutSelectors";
import { getAllLeaves } from "@/utils/panelTree";
import type { PanelNode, TabGroup } from "@/types/terminal";
import { getActionAccelerator } from "@/services/keybindings";
import { actionLabel, actionTitle } from "@/services/actionLabel";
import { NewTerminalSplitButton } from "@/components/Terminal/NewTerminalSplitButton";
import { FirstRunImportActions } from "./FirstRunImportActions";
import { ReopenClosedTabButton } from "./ReopenClosedTabButton";
import { FIRST_STEP_ACTIONS } from "@/utils/firstStepActions";
import { LockedStoreState } from "@/components/Settings/LockedStoreState";
import { useLockedStores } from "@/hooks/useLockedStores";
import "./EmptyWindowState.css";

/** How many connections the compact state of an empty panel lists. */
const COMPACT_RECENT = 3;

/** One label and glyph per first step, shared with the sidebar and the palette (#8537). */
const { newConnection, newTerminal } = FIRST_STEP_ACTIONS;

/**
 * The test ids of the empty state's split New terminal (#9035): the main half
 * keeps `empty-window-new-terminal`, and the shells are `empty-window-shell-<key>`.
 */
const NEW_TERMINAL_TEST_IDS = {
  testIdPrefix: "empty-window-new-terminal",
  rowTestIdPrefix: "empty-window-shell",
} as const;

/** The welcome of a window with no saved connections yet (#6578). */
export const WELCOME_TITLE = "Start with a connection";

/** What termiHub is for, on the welcome (#6578), naming the registry's types (#8469). */
export function welcomePurpose(types: string): string {
  return `${productSentence(types)} Save one to open it again in one click.`;
}

/** The compact state's hint that a tab can be dragged into the panel (#7058). */
export const DRAG_TAB_HINT = "Or drag a tab here.";

/** The empty window's pointer to the command palette, before its key (#7199). */
export const PALETTE_HINT = "Find any command with";

/**
 * The welcome's privacy line (#7198): the update check is the one request
 * termiHub makes on its own, 5 seconds after start, so the welcome says so
 * before it happens.
 */
export const PRIVACY_LINE = "termiHub checks GitHub for updates automatically.";

/** The compact state's title when its panel is the only one of a tab group (#8358). */
export const EMPTY_GROUP_TITLE = "This tab group is empty";

/**
 * What the compact state's close button closes (#8358).
 *
 * - `panel`: the panel shares its group with others, so closing it undoes a split.
 * - `group`: the panel is its group's only one, and the window has other groups,
 *   so the button closes the group (closing the sole panel would do nothing).
 * - `null`: the only panel of the only group; nothing can close, so no button.
 */
export type EmptyPanelClose = { kind: "panel" } | { kind: "group"; groupId: string } | null;

/**
 * Decide {@link EmptyPanelClose} for `panelId`, from the window's groups and the
 * active group's live tree (inactive groups keep their own saved tree).
 */
export function emptyPanelClose(
  panelId: string,
  tabGroups: readonly TabGroup[],
  activeTree: PanelNode,
  activeGroupId: string
): EmptyPanelClose {
  for (const group of tabGroups) {
    const leaves = getAllLeaves(groupRenderTree(group, activeTree, activeGroupId));
    if (!leaves.some((leaf) => leaf.id === panelId)) continue;
    if (leaves.length > 1) return { kind: "panel" };
    return tabGroups.length > 1 ? { kind: "group", groupId: group.id } : null;
  }
  // Not found in any group (e.g. mid-transition): the active tree decides.
  return getAllLeaves(activeTree).length > 1 ? { kind: "panel" } : null;
}

/** Props of {@link EmptyWindowState}. */
export interface EmptyWindowStateProps {
  /** The empty panel of a split it stands in (#6162); none for an empty window. */
  panelId?: string;
}

/**
 * First-class empty-window call-to-action (#1902, epic #1899).
 *
 * A native window can exist with **zero tabs** — right after *New Window*, or
 * after its last tab is moved or closed. Rather than an accidental blank pane,
 * the content area shows a deliberate CTA so the window is immediately useful:
 * start a local shell here, or reach a saved connection from this window. The
 * activity bar and sidebar stay mounted (they live outside this component), so a
 * connection can be launched straight into the empty window.
 *
 * Because this is also the closest thing to a first-run screen, the actions
 * adapt to what the user actually has (#5856):
 *
 * - **≥1 saved connection:** up to five of them, most recently opened first,
 *   as one-click buttons that connect exactly like the sidebar. Connections
 *   saved on remote agents count too (#9171): the palette's entries for them
 *   ({@link agentConnectionEntries}), named with their agent, ranked by their
 *   definition's last use, and opened as their Favorites row opens them,
 *   connecting the agent first when needed. No generic
 *   "Open connection…" and no "New connection" (the sidebar has one).
 * - **No saved connection** (a fresh or wiped profile): a welcome that says what
 *   termiHub is for, with **one** primary button, "New connection" (#6578),
 *   and "New terminal" as secondary. Under them, the import route
 *   ({@link FirstRunImportActions}): a MobaXterm configuration or
 *   `~/.ssh/config` hosts found on this computer, a link to Settings ▸
 *   Import & migration and, as a second quiet link beside it, "Restore from
 *   backup…" (#9106: few first-run users have a backup). Last, one muted line
 *   says termiHub checks GitHub for updates, with links to the privacy notice
 *   and Settings ▸ Updates (#7198); it shows only while automatic update checks
 *   are on. The sidebar's first-run card collapses to its compact line
 *   meanwhile (#9106), so the pitch and the first steps appear once.
 *
 * "New terminal" is the tab bar's split control with a label
 * ({@link NewTerminalSplitButton}, #9035): its "▾" offers the same shell
 * choices as the tab bar's "+ ▾", and in an empty panel the chosen shell opens
 * in that panel.
 *
 * The power-user "Move to window" hint is shown only when more than one window
 * is actually open.
 *
 * Rendered by {@link SplitView} in place of the tab-group/tab-bar tree while the
 * window holds no tabs; every action runs against *this* window's store, so a
 * launched session (or a tab moved in via "Move to window") replaces the CTA
 * with the normal tab UI.
 *
 * With `panelId` it is the compact state of one empty panel in a split (#6162):
 * the same next steps, a new terminal or a recent connection, opened in that
 * panel; the window-level hints (restore, new connection, move a tab in) stay
 * with the empty window. It also says a tab can be dragged in and offers
 * "Close panel" (the toolbar's action and shortcut) to undo the split (#7058).
 * When the panel is its tab group's only one, it says the group is empty and
 * offers "Close group" instead, through the chip X's guarded close; in the only
 * panel of the only group it offers no close at all (#8358, see
 * {@link emptyPanelClose}).
 */
export function EmptyWindowState({ panelId }: EmptyWindowStateProps = {}) {
  const connectionTypes = useConnectionTypesList();
  const addLocalShellTab = useAppStore((s) => s.addLocalShellTab);
  const setActivePanel = useAppStore((s) => s.setActivePanel);
  const openConnectionEditorTab = useAppStore((s) => s.openConnectionEditorTab);
  const setCommandPaletteOpen = useAppStore((s) => s.setCommandPaletteOpen);
  const sessionHistory = useAppStore((s) => s.sessionHistory);
  const autoCheckUpdates = useProjectedSettings().updates?.autoCheck ?? true;
  const { connections } = useProjectedConnections();
  const experimental = useExperimentalFeatures();
  const { agentCandidates, agentDefinitions } = useAgentSources(experimental);
  const agentConnections = useMemo(
    () => agentConnectionEntries(agentCandidates),
    [agentCandidates]
  );
  const connectAgent = useConnectAgent();
  const { count: windowCount } = useWindowInfo();
  const [restoreOpen, setRestoreOpen] = useState(false);
  const recentLabelId = useId();
  const tabGroups = useLayoutTabGroups();
  const activeTree = useLayoutRenderTree();
  const activeGroupId = useActiveTabGroupId();
  const connectionsLocked = useLockedStores().includes("connections");

  const compact = panelId !== undefined;
  // Saved anywhere: on this computer or on a remote agent (#9171).
  const hasConnections = connections.length > 0 || agentConnections.length > 0;
  const multiWindow = !compact && windowCount > 1;
  // A window with nothing saved yet is the first-run welcome (#6578).
  const welcome = !compact && !hasConnections;
  const recent = pickRecentEntries(
    connections,
    agentConnections,
    (entry) => agentDefinitionLastUsed(agentDefinitions, entry.agentId, entry.definitionId),
    sessionHistory
  );
  const shown = compact ? recent.entries.slice(0, COMPACT_RECENT) : recent.entries;
  const shownNames = shown.map((e) =>
    e.kind === "saved" ? e.connection.name : e.agentConnection.label
  );
  // The palette's live binding (platform names, user rebinding) for the hint (#7199).
  const paletteKey = compact ? null : getActionAccelerator("command-palette");
  const closePanelTitle = actionTitle("close-panel");
  const close =
    panelId === undefined ? null : emptyPanelClose(panelId, tabGroups, activeTree, activeGroupId);
  const emptyTitle =
    close?.kind === "group" ? EMPTY_GROUP_TITLE : compact ? "This panel is empty" : null;
  // Whatever starts here opens in this panel.
  const here = () => {
    if (panelId !== undefined) setActivePanel(panelId);
  };

  // A newer termiHub saved the connections (#9368): not a first run. Say why
  // the list is empty and offer no import or new connection, which this
  // version cannot save; a local terminal still works.
  if (!compact && !hasConnections && connectionsLocked) {
    return (
      <div className="empty-window" data-testid="empty-window-state">
        <LockedStoreState variant="card" stores={["connections"]} data-testid="empty-window-locked">
          <NewTerminalSplitButton
            title={newTerminal.label}
            label={newTerminal.label}
            variant="secondary"
            onNewTerminal={() => {
              addLocalShellTab();
            }}
            {...NEW_TERMINAL_TEST_IDS}
          />
        </LockedStoreState>
        <ReopenClosedTabButton />
      </div>
    );
  }

  return (
    <div
      className={compact ? "empty-window empty-window--compact" : "empty-window"}
      data-testid={compact ? "empty-panel-state" : "empty-window-state"}
    >
      <EmptyState
        variant="card"
        icon={
          compact ? undefined : welcome ? (
            <Network size={ICON_SIZE.xl} strokeWidth={1.5} />
          ) : (
            <AppWindow size={ICON_SIZE.xl} strokeWidth={1.5} />
          )
        }
        title={emptyTitle ?? (welcome ? WELCOME_TITLE : "This window is empty")}
        description={
          <>
            {compact
              ? hasConnections
                ? "Start a local terminal here, or open one of your connections."
                : "Start a local terminal here."
              : hasConnections
                ? "Start a local terminal, or open one of your connections."
                : welcomePurpose(connectionTypes)}
            {multiWindow && (
              <>
                {" "}
                You can also move a tab in from another window with{" "}
                <strong>Tab ▸ Move tab to window</strong>.
              </>
            )}
          </>
        }
        action={
          <div className="empty-window__actions">
            {welcome ? (
              <>
                <div className="empty-window__row">
                  <ActionKeyTooltip action="new-connection">
                    <Button
                      variant="primary"
                      size="sm"
                      icon={<newConnection.icon size={ICON_SIZE.sm} />}
                      onClick={() => openConnectionEditorTab("new")}
                      data-testid="empty-window-new-connection"
                    >
                      {newConnection.label}
                    </Button>
                  </ActionKeyTooltip>
                  <NewTerminalSplitButton
                    title={newTerminal.label}
                    label={newTerminal.label}
                    variant="secondary"
                    onNewTerminal={() => {
                      addLocalShellTab();
                    }}
                    {...NEW_TERMINAL_TEST_IDS}
                  />
                </div>
                <FirstRunImportActions onRestore={() => setRestoreOpen(true)} />
              </>
            ) : (
              <div className="empty-window__row">
                <NewTerminalSplitButton
                  title={newTerminal.label}
                  label={newTerminal.label}
                  variant="primary"
                  panelId={panelId}
                  onNewTerminal={() => {
                    if (panelId !== undefined) addLocalShellTab({ panelId });
                    else addLocalShellTab();
                  }}
                  {...NEW_TERMINAL_TEST_IDS}
                />
                {panelId !== undefined && close?.kind === "panel" && (
                  <Tooltip content={closePanelTitle} side="bottom">
                    <Button
                      variant="secondary"
                      size="sm"
                      icon={<X size={ICON_SIZE.sm} />}
                      onClick={() => closePanelGuarded(panelId)}
                      data-testid="empty-panel-close"
                    >
                      {actionLabel("close-panel")}
                    </Button>
                  </Tooltip>
                )}
                {close?.kind === "group" && (
                  <Button
                    variant="secondary"
                    size="sm"
                    icon={<X size={ICON_SIZE.sm} />}
                    onClick={() => closeTabGroupGuarded(close.groupId)}
                    data-testid="empty-group-close"
                  >
                    Close group
                  </Button>
                )}
              </div>
            )}
            <ReopenClosedTabButton panelId={panelId} />
            {compact && (
              <p className="empty-window__hint" data-testid="empty-panel-drag-hint">
                {DRAG_TAB_HINT}
              </p>
            )}
            {hasConnections && (
              <div
                className="empty-window__recent"
                role="group"
                aria-labelledby={recentLabelId}
                data-testid="empty-window-recent"
              >
                <p id={recentLabelId} className="empty-window__recent-label">
                  {recent.fromHistory ? "Recent connections" : "Your connections"}
                </p>
                {shown.map((recentEntry) => {
                  if (recentEntry.kind === "agent") {
                    const entry = recentEntry.agentConnection;
                    return (
                      <Button
                        key={entry.key}
                        variant="ghost"
                        size="sm"
                        fullWidth
                        className="empty-window__recent-item"
                        icon={
                          <ConnectionIcon
                            config={favoriteDetailsIconConfig(entry.details)}
                            customIcon={entry.details.icon}
                            iconColor={entry.details.iconColor}
                            iconEmoji={entry.details.iconEmoji}
                            size={ICON_SIZE.sm}
                          />
                        }
                        onClick={() => {
                          here();
                          void openAgentConnection(
                            {
                              agent: { id: entry.agentId, name: entry.agentName },
                              definitionId: entry.definitionId,
                              details: entry.details,
                            },
                            connectAgent
                          );
                        }}
                        data-testid={`empty-window-recent-agent-${entry.agentId}-${entry.definitionId}`}
                      >
                        <TruncatedText
                          className="empty-window__recent-name"
                          keepEnd={MIDDLE_TRUNCATION_TAIL_CHARS}
                          siblings={shownNames}
                        >
                          {entry.label}
                        </TruncatedText>
                        <span className="empty-window__recent-agent">
                          {tf("agent.palette.on", { agent: entry.agentName })}
                        </span>
                      </Button>
                    );
                  }
                  const { connection } = recentEntry;
                  return (
                    <Button
                      key={connection.id}
                      variant="ghost"
                      size="sm"
                      fullWidth
                      className="empty-window__recent-item"
                      icon={
                        <ConnectionIcon
                          config={connection.config}
                          customIcon={connection.icon}
                          iconColor={connection.iconColor}
                          iconEmoji={connection.iconEmoji}
                          size={ICON_SIZE.sm}
                        />
                      }
                      onClick={() => {
                        here();
                        void connectSavedConnection(connection);
                      }}
                      data-testid={`empty-window-recent-${connection.id}`}
                    >
                      <TruncatedText
                        className="empty-window__recent-name"
                        keepEnd={MIDDLE_TRUNCATION_TAIL_CHARS}
                        siblings={shownNames}
                      >
                        {connection.name}
                      </TruncatedText>
                    </Button>
                  );
                })}
              </div>
            )}
            {paletteKey && (
              <p className="empty-window__hint" data-testid="empty-window-palette-hint">
                {PALETTE_HINT}{" "}
                <button
                  type="button"
                  className="empty-window__key"
                  onClick={() => setCommandPaletteOpen(true)}
                  aria-label={`Open the command palette (${paletteKey})`}
                  data-testid="empty-window-palette-key"
                >
                  <Shortcut keys={paletteKey} />
                </button>
              </p>
            )}
            {welcome && autoCheckUpdates && (
              <p className="empty-window__hint" data-testid="empty-window-privacy">
                {PRIVACY_LINE}{" "}
                <span className="empty-window__privacy-links">
                  <Button
                    variant="link"
                    size="sm"
                    aria-label="Privacy notice"
                    onClick={() => {
                      openDoc(PRIVACY_DOC).catch((err: unknown) => {
                        toast.failure({ title: "Couldn't open the privacy notice", reason: err });
                      });
                    }}
                    data-testid="empty-window-privacy-link"
                    opensExternal
                  >
                    Privacy
                  </Button>
                  <span aria-hidden="true"> · </span>
                  <Button
                    variant="link"
                    size="sm"
                    aria-label="Change update checks"
                    onClick={openUpdatesPage}
                    data-testid="empty-window-privacy-change"
                  >
                    Change
                  </Button>
                </span>
              </p>
            )}
          </div>
        }
      />
      {welcome && <BackupRestoreDialog open={restoreOpen} onOpenChange={setRestoreOpen} />}
    </div>
  );
}
