/**
 * What an agent's header row, its inline actions and its context menu read
 * and do. Shared by {@link AgentHeader}, `AgentHeaderAction` and
 * `AgentHeaderMenuItems`.
 */
import type { AppState } from "@/store/appStore";
import type { AgentSetupPhase } from "@/store/agentSetupStatus";
import type { SetupElapsedView } from "../agentSetupElapsed";
import type { OpenAfterMenuClose } from "../useOpenAfterMenuClose";
import type { AgentRowPresentation } from "./agentRowPresentation";
import type { AgentSetupDialogMode, AgentSetupSource } from "../AgentSetupDialog";
import type { RowReasonStep } from "../RowReasonLine";

/** The agent's state as its header shows it. */
export interface AgentHeaderView {
  isConnected: boolean;
  isConnecting: boolean;
  isReconnecting: boolean;
  isDisconnected: boolean;
  /** How the row presents its connection state (#5621). */
  rowPresentation: AgentRowPresentation;
  /** A setup running on (or just finished on) the agent's host (#5906). */
  setupPhase: AgentSetupPhase | undefined;
  /** The running setup's clock (#6692). */
  setupElapsed: SetupElapsedView | null;
  /** The reason line already offers Set up agent (#6721). */
  reasonOffersSetup: boolean;
  /** An outdated or incompatible agent offers Update agent (#4038). */
  canUpdateAgent: boolean;
  /**
   * A connected agent that does not work with this termiHub until it is
   * updated: Update agent… is its row action and first menu item (#8268).
   */
  updateRequired: boolean;
  /** The agent was installed unverified: offer to replace it (#7880). */
  canReplaceUnverified: boolean;
  canMoveUp: boolean;
  canMoveDown: boolean;
  /** The agent has saved folders (Collapse/Expand all, #7986). */
  hasFolders: boolean;
  /**
   * The steps of the lines under the row that no other item of its menu takes
   * (#9338): a failed connect's reason line and a stalled setup's line (#9354).
   * The menu lists them after its state action, the keyboard's way to them, as
   * the lines' own buttons are pointer-only in the tree.
   */
  reasonSteps?: readonly RowReasonStep[];
}

/** What the agent's header actions and context menu do. */
export interface AgentHeaderActions {
  toggleRemoteAgent: AppState["toggleRemoteAgent"];
  handleConnect: () => Promise<void>;
  handleCancelConnect: () => Promise<void>;
  handleStopReconnecting: () => Promise<void>;
  openSetupDialog: (mode?: AgentSetupDialogMode, presetSource?: AgentSetupSource) => void;
  handleNewConnection: (folderId?: string | null) => void;
  /** Opens the root New Folder input once the menu has closed (#5337). */
  newFolderMenu: OpenAfterMenuClose;
  handleRefresh: () => void;
  setRunningSessionsOpen: (open: boolean) => void;
  handleOpenUpdate: () => Promise<void>;
  handleDisconnectFromMenu: () => void;
  requestShutdown: () => void;
  handleNewShellSession: () => void;
  handleNewSerialSession: (port: string) => void;
  /** Move the agent one place up or down; omitted = no reorder (#4641). */
  onMoveBy?: (agentId: string, delta: -1 | 1) => void;
  openConnectionEditorTab: AppState["openConnectionEditorTab"];
  /** Rename the agent in place: the menu's Rename and F2 (#8468). */
  startRename: () => void;
  /** Delete the agent: its confirm, then Undo (#10132). */
  requestDelete: () => void;
  /** Collapse all / Expand all of the agent's folders (#7986). */
  setAllFoldersExpanded: (expanded: boolean) => void;
  /** Take a step of a line under the row (#9338, #9354). */
  takeReasonStep?: (step: string) => void;
}
