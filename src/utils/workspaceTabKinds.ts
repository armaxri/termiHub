/**
 * Saving and restoring the non-terminal tabs of a workspace or last session
 * (#7057): remote desktop, file browser, editor, network tool and transfer
 * view tabs.
 *
 * Every tab is kept **by reference**, never by content: a graphical or
 * file-browser tab by its saved connection (or a secret-free inline config), an
 * editor tab by its file path (a remote file's also by its saved connection,
 * #7070), a network tool by the tool and its prefilled target. A tab that
 * cannot come back (an unsaved buffer, a remote file of an unsaved connection,
 * a kind this version does not know) is reported as skipped so the restore can
 * name it instead of dropping it silently.
 */

import type { WorkspaceTabDef } from "@/types/workspace";
import type { ConnectionConfig, NetworkTool, TabContentType, TerminalTab } from "@/types/terminal";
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
}

/** What building a layout found besides its tabs (#7057). */
export interface RestoreBuildOutcome {
  /** Colors of the built tabs, by their new tab id. */
  tabColors: Record<string, string>;
  /** Saved tabs that were not reopened. */
  skipped: SkippedRestoreTab[];
}

/** A fresh, empty {@link RestoreBuildOutcome}. */
export function emptyRestoreOutcome(): RestoreBuildOutcome {
  return { tabColors: {}, skipped: [] };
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
      },
    };
  }
  const meta = tab.transferViewMeta;
  return {
    ...base,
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
      reason: "its connection no longer exists",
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
    return {
      skipped: {
        title,
        reason: editor?.remote ? "the file is on a remote session" : "it was never saved",
      },
    };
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
  if (!saved) return { skipped: { title, reason: "its connection no longer exists" } };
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

/**
 * Rebuild a saved non-terminal tab (`tabDef.kind` set), or report why it is
 * skipped. The caller gives the tab its id and panel.
 */
export function buildKindTab(
  tabDef: WorkspaceTabDef,
  savedConnections: SavedConnection[]
): KindTabResult {
  const kind = tabDef.kind ?? "";
  if (kind === "remote-desktop" || kind === "file-browser") {
    return buildConnectionKindTab(kind as TabContentType, tabDef, savedConnections);
  }
  if (kind === "editor") return buildEditorTab(tabDef, savedConnections);
  if (kind === "network-tool" && tabDef.networkTool) {
    const { tool, prefillHost, prefillPorts, connectionId } = tabDef.networkTool;
    return {
      opens: "other",
      tab: {
        sessionId: null,
        title: tabDef.title ?? networkToolTabTitle(tool as NetworkTool, prefillHost),
        connectionType: "local",
        contentType: "network-diagnostic",
        config: NO_CONNECTION,
        networkDiagnosticMeta: {
          tool: tool as NetworkTool,
          ...(prefillHost ? { prefillHost } : {}),
          ...(prefillPorts ? { prefillPorts } : {}),
          ...(connectionId ? { connectionId } : {}),
        },
      },
    };
  }
  if (kind === "transfer-view") {
    return {
      opens: "other",
      tab: {
        sessionId: null,
        title: tabDef.title ?? "File transfer",
        connectionType: "local",
        contentType: "transfer-view",
        config: NO_CONNECTION,
        transferViewMeta: {
          remoteTabId: null,
          ...(tabDef.transferView?.localPath ? { localPath: tabDef.transferView.localPath } : {}),
          ...(tabDef.transferView?.remotePath
            ? { remotePath: tabDef.transferView.remotePath }
            : {}),
        },
      },
    };
  }
  return {
    skipped: {
      title: tabDef.title ?? kind,
      reason: "this version of termiHub cannot open it",
    },
  };
}
