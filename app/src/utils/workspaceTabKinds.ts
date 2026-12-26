/**
 * Saving and restoring the non-terminal tabs of a workspace or last session
 * (#7057): remote desktop, file browser, editor, network tool and transfer
 * view tabs.
 *
 * Every tab is kept **by reference**, never by content: a graphical or
 * file-browser tab by its saved connection (or a secret-free inline config), an
 * editor tab by its file path (a remote file's also by its saved connection,
 * #7070), a network tool by the tool, its prefilled target and the agent it
 * runs on, a transfer view by its directories and its remote pane's saved
 * connection (#7071). A tab that
 * cannot come back (an unsaved buffer, a remote file of an unsaved connection,
 * a kind this version does not know) is reported as skipped so the restore can
 * name it instead of dropping it silently.
 */

import type { WorkspaceTabDef } from "@/types/workspace";
import type {
  ConnectionConfig,
  NetworkTool,
  TabContentType,
  TerminalOptions,
  TerminalTab,
  TransferViewMeta,
} from "@/types/terminal";
import type { SavedConnection } from "@/types/connection";
import { getBasename } from "@/utils/paths";
import { networkToolTabTitle } from "@/utils/networkToolTabTitle";

/** The saved `kind` of a non-terminal tab. */
export type WorkspaceTabKind =
  | "remote-desktop"
  | "file-browser"
  | "editor"
  | "network-tool"
  | "transfer-view";

/** A saved tab the restore could not bring back, named in the restore notice. */
export interface SkippedRestoreTab {
  title: string;
  reason: string;
  /**
   * The tab held text that existed nowhere else — an editor buffer that was
   * never saved to a file — so not reopening it lost that text (#8359).
   */
  lostText?: true;
}

/** The reason a skipped tab gives when its saved connection was deleted. */
export const DELETED_CONNECTION_REASON = "its connection no longer exists";

/** What building a layout found besides its tabs (#7057). */
export interface RestoreBuildOutcome {
  /** Colors of the built tabs, by their new tab id. */
  tabColors: Record<string, string>;
  /**
   * Terminal options of the built tabs opened from a saved connection or agent
   * definition, by their new tab id (#7132): the same ones `addTab` seeds.
   */
  tabTerminalOptions: Record<string, TerminalOptions>;
  /** Saved tabs that were not reopened. */
  skipped: SkippedRestoreTab[];
}

/** A fresh, empty {@link RestoreBuildOutcome}. */
export function emptyRestoreOutcome(): RestoreBuildOutcome {
  return { tabColors: {}, tabTerminalOptions: {}, skipped: [] };
}

/** Connection-backed kinds: saved like a terminal, connecting when shown. */
const CONNECTION_KINDS: ReadonlySet<string> = new Set(["remote-desktop", "file-browser"]);

/** Config keys whose string value is a secret and never written to disk. */
const SECRET_KEY = /(password|passphrase|secret|token)$/i;

/**
 * `value` without any secret string (a `password`, `sshPassword`, key
 * passphrase, token, …), at any depth. Booleans such as `savePassword` stay.
 */
export function withoutSecrets<T>(value: T): T {
  if (Array.isArray(value)) return value.map((v) => withoutSecrets(v)) as T;
  if (value === null || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
    if (typeof v === "string" && SECRET_KEY.test(key)) continue;
    out[key] = withoutSecrets(v);
  }
  return out as T;
}

/** The saved kind of a live tab, or `null` for a tab that is not saved this way. */
function kindOf(contentType: TabContentType): WorkspaceTabKind | null {
  switch (contentType) {
    case "remote-desktop":
    case "file-browser":
    case "editor":
    case "transfer-view":
      return contentType;
    case "network-diagnostic":
      return "network-tool";
    default:
      return null;
  }
}

/** Whether a live tab is one {@link captureKindTab} saves. */
export function isCapturedKind(tab: TerminalTab): boolean {
  return kindOf(tab.contentType) !== null;
}

/**
 * Whether saving the layout as a workspace keeps this live tab (#8953):
 * terminals, agent-error tabs and the kinds {@link captureKindTab} saves.
 * Settings and editors of settings-type items are left out.
 */
export function isSavedInWorkspace(tab: TerminalTab): boolean {
  return tab.contentType === "terminal" || tab.contentType === "agent-error" || isCapturedKind(tab);
}

/**
 * The saved connection a live tab was opened from: by the id it carries, else
 * by an identical (secret-free) config.
 */
export function findSavedConnection(
  tab: TerminalTab,
  savedConnections: SavedConnection[]
): SavedConnection | undefined {
  if (tab.connectionId) {
    const byId = savedConnections.find((c) => c.id === tab.connectionId);
    if (byId) return byId;
  }
  const config = JSON.stringify(withoutSecrets(tab.config.config));
  return savedConnections.find(
    (c) =>
      c.config.type === tab.config.type &&
      JSON.stringify(withoutSecrets(c.config.config)) === config
  );
}

/**
 * Capture a non-terminal live tab by reference, or `null` when it is a kind
 * that is not saved (settings, editors of connections, …).
 */
export function captureKindTab(
  tab: TerminalTab,
  savedConnections: SavedConnection[],
  liveTabs: readonly TerminalTab[] = []
): WorkspaceTabDef | null {
  const kind = kindOf(tab.contentType);
  if (kind === null) return null;
  const base: WorkspaceTabDef = { kind, title: tab.title };
  if (CONNECTION_KINDS.has(kind)) {
    const saved = findSavedConnection(tab, savedConnections);
    if (saved) return { ...base, connectionRef: saved.id };
    return {
      ...base,
      inlineConfig: withoutSecrets(tab.config) as { type: string; config: Record<string, unknown> },
    };
  }
  if (kind === "editor") {
    const meta = tab.editorMeta;
    if (!meta || meta.scratch) return { ...base, editor: { unsaved: true } };
    if (meta.isRemote) {
      // By its saved connection and remote path, never its content (#7070).
      const connectionId = remoteEditorConnectionId(tab, savedConnections, liveTabs);
      if (!connectionId) return { ...base, editor: { remote: true } };
      return {
        ...base,
        connectionRef: connectionId,
        editor: { filePath: meta.filePath, remote: true },
      };
    }
    return { ...base, editor: { filePath: meta.filePath } };
  }
  if (kind === "network-tool") {
    const meta = tab.networkDiagnosticMeta;
    if (!meta) return null;
    return {
      ...base,
      networkTool: {
        tool: meta.tool,
        ...(meta.prefillHost ? { prefillHost: meta.prefillHost } : {}),
        ...(meta.prefillPorts ? { prefillPorts: meta.prefillPorts } : {}),
        ...(meta.connectionId ? { connectionId: meta.connectionId } : {}),
        // Its own agent, so a restart never moves it to this computer (#7071).
        ...(meta.runLocation?.kind === "agent" ? { runAgentId: meta.runLocation.agentId } : {}),
      },
    };
  }
  const meta = tab.transferViewMeta;
  // The remote pane by its saved connection, never its session (#7071).
  const remoteConnection = transferRemoteConnectionId(meta, savedConnections, liveTabs);
  return {
    ...base,
    ...(remoteConnection ? { connectionRef: remoteConnection } : {}),
    transferView: {
      ...(meta?.localPath ? { localPath: meta.localPath } : {}),
      ...(meta?.remotePath ? { remotePath: meta.remotePath } : {}),
    },
  };
}

/**
 * The saved connection a remote editor tab belongs to (#7070): the one it
 * recorded, else the one of the tab that owns its session. Undefined when that
 * connection is not saved, so the tab cannot be reopened by reference.
 */
function remoteEditorConnectionId(
  tab: TerminalTab,
  savedConnections: SavedConnection[],
  liveTabs: readonly TerminalTab[]
): string | undefined {
  const meta = tab.editorMeta;
  if (!meta) return undefined;
  if (meta.connectionId && savedConnections.some((c) => c.id === meta.connectionId)) {
    return meta.connectionId;
  }
  const owningTabId = meta.sessionKey?.startsWith("session:")
    ? meta.sessionKey.slice("session:".length)
    : undefined;
  const owner =
    (owningTabId ? liveTabs.find((t) => t.id === owningTabId) : undefined) ??
    (meta.sessionBrowser
      ? liveTabs.find((t) => t.sessionId === meta.sessionBrowser?.sessionId)
      : undefined);
  return owner ? findSavedConnection(owner, savedConnections)?.id : undefined;
}

/**
 * The saved connection behind a transfer view's remote pane (#7071): the one
 * of the tab it is paired with, else the one a restored view still waits for.
 * Undefined when the view is unpaired or its session is not from a saved
 * connection.
 */
function transferRemoteConnectionId(
  meta: TransferViewMeta | undefined,
  savedConnections: SavedConnection[],
  liveTabs: readonly TerminalTab[]
): string | undefined {
  if (!meta) return undefined;
  const paired = meta.remoteTabId ? liveTabs.find((t) => t.id === meta.remoteTabId) : undefined;
  if (paired) return findSavedConnection(paired, savedConnections)?.id;
  const waiting = meta.remoteConnectionId;
  return waiting && savedConnections.some((c) => c.id === waiting) ? waiting : undefined;
}

/** The tab fields a restored non-terminal tab starts from. */
export type BuiltKindTab = Omit<TerminalTab, "id" | "panelId" | "isActive">;

/** How {@link buildKindTab} resolved a saved tab. */
export type KindTabResult =
  | { tab: BuiltKindTab; opens: "inline" | "saved" | "other" }
  | { skipped: SkippedRestoreTab };

/** The config of a tab that opens no connection. */
const NO_CONNECTION: ConnectionConfig = { type: "local", config: {} };

/** Default name of a connection-backed tab with neither title nor saved name. */
function connectionKindTitle(kind: string, config: ConnectionConfig): string {
  if (config.type) return config.type.toUpperCase();
  return kind === "file-browser" ? "File browser" : "Remote desktop";
}

/** Rebuild a saved connection-backed tab, idle until it is shown. */
function buildConnectionKindTab(
  kind: TabContentType,
  tabDef: WorkspaceTabDef,
  savedConnections: SavedConnection[]
): KindTabResult {
  const saved = tabDef.connectionRef
    ? savedConnections.find((c) => c.id === tabDef.connectionRef)
    : undefined;
  if (saved) {
    return {
      opens: "saved",
      tab: {
        sessionId: null,
        title: tabDef.title ?? saved.name,
        connectionType: saved.config.type,
        contentType: kind,
        config: saved.config,
        connectionId: saved.id,
        connectOnShow: true,
      },
    };
  }
  if (tabDef.inlineConfig) {
    const config = tabDef.inlineConfig as ConnectionConfig;
    return {
      opens: "inline",
      tab: {
        sessionId: null,
        title: tabDef.title ?? connectionKindTitle(kind, config),
        connectionType: config.type,
        contentType: kind,
        config,
        connectOnShow: true,
      },
    };
  }
  return {
    skipped: {
      title: tabDef.title ?? connectionKindTitle(kind, NO_CONNECTION),
      reason: DELETED_CONNECTION_REASON,
    },
  };
}

/** Rebuild a saved editor tab from its file path. */
function buildEditorTab(
  tabDef: WorkspaceTabDef,
  savedConnections: SavedConnection[]
): KindTabResult {
  const editor = tabDef.editor;
  const title = tabDef.title ?? (editor?.filePath ? getBasename(editor.filePath) : "Untitled");
  if (editor?.remote && editor.filePath && tabDef.connectionRef) {
    return buildRemoteEditorTab(title, editor.filePath, tabDef.connectionRef, savedConnections);
  }
  if (!editor?.filePath || editor.remote || editor.unsaved) {
    if (editor?.remote) {
      return { skipped: { title, reason: "the file is on a remote session" } };
    }
    return { skipped: { title, reason: "it was never saved", lostText: true } };
  }
  return {
    opens: "other",
    tab: {
      sessionId: null,
      title,
      connectionType: "local",
      contentType: "editor",
      config: NO_CONNECTION,
      editorMeta: { filePath: editor.filePath, isRemote: false },
    },
  };
}

/**
 * Rebuild a remote file's editor tab (#7070). It comes back waiting: it has no
 * session yet, and loads the file once a session of its connection connects.
 */
function buildRemoteEditorTab(
  title: string,
  filePath: string,
  connectionRef: string,
  savedConnections: SavedConnection[]
): KindTabResult {
  const saved = savedConnections.find((c) => c.id === connectionRef);
  if (!saved) return { skipped: { title, reason: DELETED_CONNECTION_REASON } };
  return {
    opens: "other",
    tab: {
      sessionId: null,
      title,
      connectionType: "local",
      contentType: "editor",
      config: NO_CONNECTION,
      editorMeta: { filePath, isRemote: true, connectionId: saved.id },
    },
  };
}

/** The agents a restore knows of, so an agent-run tool can check its agent (#7071). */
export type KnownAgents = readonly { id: string }[];

/**
 * Rebuild a saved network tool tab. One saved with an agent of its own runs on
 * that agent again (#7071); when the agent is gone (`agents` given and it is
 * not among them) the tab is skipped and named, never moved to this computer.
 */
function buildNetworkToolTab(
  tabDef: WorkspaceTabDef,
  networkTool: NonNullable<WorkspaceTabDef["networkTool"]>,
  agents: KnownAgents | undefined
): KindTabResult {
  const { tool, prefillHost, prefillPorts, connectionId, runAgentId } = networkTool;
  const title = tabDef.title ?? networkToolTabTitle(tool as NetworkTool, prefillHost);
  if (runAgentId && agents && !agents.some((a) => a.id === runAgentId)) {
    return { skipped: { title, reason: "its agent no longer exists" } };
  }
  return {
    opens: "other",
    tab: {
      sessionId: null,
      title,
      connectionType: "local",
      contentType: "network-diagnostic",
      config: NO_CONNECTION,
      networkDiagnosticMeta: {
        tool: tool as NetworkTool,
        ...(prefillHost ? { prefillHost } : {}),
        ...(prefillPorts ? { prefillPorts } : {}),
        ...(connectionId ? { connectionId } : {}),
        ...(runAgentId ? { runLocation: { kind: "agent" as const, agentId: runAgentId } } : {}),
      },
    },
  };
}

/**
 * Rebuild a saved transfer view. One saved paired with a saved connection
 * (`connectionRef`, #7071) comes back waiting for it and pairs with a
 * connected session of that connection once one is up; when that connection
 * is gone the tab is skipped and named.
 */
function buildTransferViewTab(
  tabDef: WorkspaceTabDef,
  savedConnections: SavedConnection[]
): KindTabResult {
  const title = tabDef.title ?? "File transfer";
  const ref = tabDef.connectionRef;
  if (ref && !savedConnections.some((c) => c.id === ref)) {
    return { skipped: { title, reason: DELETED_CONNECTION_REASON } };
  }
  const { localPath, remotePath } = tabDef.transferView ?? {};
  return {
    opens: "other",
    tab: {
      sessionId: null,
      title,
      connectionType: "local",
      contentType: "transfer-view",
      config: NO_CONNECTION,
      transferViewMeta: {
        remoteTabId: null,
        ...(localPath ? { localPath } : {}),
        ...(remotePath ? { remotePath } : {}),
        ...(ref ? { remoteConnectionId: ref } : {}),
      },
    },
  };
}

/**
 * Rebuild a saved non-terminal tab (`tabDef.kind` set), or report why it is
 * skipped. The caller gives the tab its id and panel. `agents`, when given,
 * are the agents an agent-run network tool may name (#7071).
 */
export function buildKindTab(
  tabDef: WorkspaceTabDef,
  savedConnections: SavedConnection[],
  agents?: KnownAgents
): KindTabResult {
  const kind = tabDef.kind ?? "";
  if (kind === "remote-desktop" || kind === "file-browser") {
    return buildConnectionKindTab(kind as TabContentType, tabDef, savedConnections);
  }
  if (kind === "editor") return buildEditorTab(tabDef, savedConnections);
  if (kind === "network-tool" && tabDef.networkTool) {
    return buildNetworkToolTab(tabDef, tabDef.networkTool, agents);
  }
  if (kind === "transfer-view") return buildTransferViewTab(tabDef, savedConnections);
  return {
    skipped: {
      title: tabDef.title ?? kind,
      reason: "this version of termiHub cannot open it",
    },
  };
}
