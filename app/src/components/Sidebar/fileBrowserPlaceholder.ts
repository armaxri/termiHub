import type { ConnectionTypeInfo } from "@/services/api";
import type { RemoteDesktopFilesStatus } from "@/hooks/useRemoteDesktopFiles";
import type { FileChannelUnavailable } from "@/types/generated/FileChannelUnavailable";
import { unavailableCopy } from "@/components/RemoteDesktop/fileTransfer";
import { AGENT_FEATURE_OFF_REASON } from "@/utils/agentFeatures";

/**
 * Why the File Browser has nothing to list (#5299).
 *
 * The sidebar used to show "No filesystem available for this connection type"
 * for every reason it had no browser — including when no tab was open at all.
 * Each reason now gets its own copy:
 *
 * - `no-tab` — nothing (or a non-connection tab such as Settings) is active;
 *   the sidebar's first-use empty state (#8539): "No files to browse yet",
 *   {@link FILE_BROWSER_PURPOSE} and the ways in (New terminal, …).
 * - `unsupported` — the active connection's type has no file system; the copy
 *   names the type by its display label (e.g. "Serial connections have no file
 *   system").
 * - `disabled` — the type can browse files, but browsing is turned off for this
 *   connection: `by: "setting"` when the global File browser setting is off
 *   (the empty state then opens that setting, #9875), `by: "connection"` when
 *   the connection's own override is.
 * - `agent-disabled` — an agent session whose type can browse files, but the
 *   agent's own File browser switch is off (#9472): the reason line
 *   {@link AGENT_FEATURE_OFF_REASON} and an **Edit agent** action.
 * - `connecting` — the type can browse files, but the session is not up yet.
 * - `transfer-view` — a transfer view (#9288): its files are in its own two
 *   panes. The tab has no session of its own, so it must never read as
 *   `connecting`.
 * - `remote-files-ready` — a remote desktop whose file route is ready but not
 *   open here yet (#9288): the copy names the file host and the empty state
 *   offers "Browse remote files", as the toolbar's Files popover does.
 * - `remote-files-unavailable` — a remote desktop whose route says why there is
 *   no file transfer: the route's own reason (`unavailableCopy`).
 * - `unavailable` — any other tab without a browser (e.g. a remote desktop whose
 *   route is still resolving or failed).
 */
export type FileBrowserPlaceholder =
  | { kind: "no-tab" }
  | { kind: "unsupported"; typeLabel: string }
  | { kind: "disabled"; by: "setting" | "connection" }
  | { kind: "agent-disabled"; agentId: string }
  | { kind: "connecting" }
  | { kind: "transfer-view" }
  | { kind: "remote-files-ready"; host: string }
  | { kind: "remote-files-unavailable"; reason: FileChannelUnavailable }
  | { kind: "unavailable" };

/**
 * What the File browser is for: the purpose line of its first-use empty state
 * (#8539), under the "No files to browse yet" title, as every sidebar area's
 * `SidebarEmptyState` has one.
 */
export const FILE_BROWSER_PURPOSE =
  "Browse the files of the terminal or connection you have open, or of this computer.";

/** A placeholder other than the first-use empty state: a single line of status. */
export type FileBrowserStatusPlaceholder = Exclude<FileBrowserPlaceholder, { kind: "no-tab" }>;

/**
 * A way on from a {@link FileBrowserStatusPlaceholder} (#9875):
 *
 * - `edit-agent` — open the agent's editor, where its File browser switch is.
 * - `browse-remote` — open the remote desktop's file route here.
 * - `file-browser-setting` — open Settings at the File browser setting.
 * - `browse-local` — "Browse this computer", as the first-use state offers.
 */
export type FileBrowserPlaceholderAction =
  | "edit-agent"
  | "browse-remote"
  | "file-browser-setting"
  | "browse-local";

/**
 * The actions a status placeholder offers, its own fix first (#9875). Every
 * one ends with `browse-local`, so this computer is one click away whatever
 * the active tab is, as {@link FILE_BROWSER_PURPOSE} promises.
 */
export function fileBrowserPlaceholderActions(
  placeholder: FileBrowserStatusPlaceholder
): FileBrowserPlaceholderAction[] {
  switch (placeholder.kind) {
    case "agent-disabled":
      return ["edit-agent", "browse-local"];
    case "remote-files-ready":
      return ["browse-remote", "browse-local"];
    case "disabled":
      return placeholder.by === "setting"
        ? ["file-browser-setting", "browse-local"]
        : ["browse-local"];
    default:
      return ["browse-local"];
  }
}

/** Copy for a {@link FileBrowserStatusPlaceholder}, in sentence case. */
export function fileBrowserPlaceholderTitle(placeholder: FileBrowserStatusPlaceholder): string {
  switch (placeholder.kind) {
    case "unsupported":
      return `${placeholder.typeLabel} connections have no file system`;
    case "disabled":
      return "File browsing is turned off for this connection";
    case "agent-disabled":
      return "File browsing is turned off for this agent";
    case "connecting":
      return "Waiting for the connection to open";
    case "transfer-view":
      return "This tab's files are in its two panes";
    case "remote-files-ready":
      return `Remote files on ${placeholder.host} are ready to browse`;
    case "remote-files-unavailable":
      return unavailableCopy(placeholder.reason).title;
    case "unavailable":
      return "This tab has no file system to browse";
  }
}

/** The second line of a {@link FileBrowserStatusPlaceholder}, when it has one. */
export function fileBrowserPlaceholderDescription(
  placeholder: FileBrowserStatusPlaceholder
): string | undefined {
  if (placeholder.kind === "agent-disabled") return AGENT_FEATURE_OFF_REASON;
  return placeholder.kind === "remote-files-unavailable"
    ? unavailableCopy(placeholder.reason).hint
    : undefined;
}

/** Inputs to {@link resolveFileBrowserPlaceholder}: the active tab and its context. */
export interface FileBrowserPlaceholderInput {
  /** Whether any tab is active in this window. */
  hasActiveTab: boolean;
  /** The active tab's content type (`"terminal"`, `"settings"`, …). */
  contentType: string | null;
  /** The active tab's connection type id (`"serial"`, `"remote-session"`, …). */
  connectionType: string | null;
  /** The active tab's session id, once established. */
  sessionId: string | null;
  /** Whether file browsing is enabled for this tab's connection (override or global). */
  fileBrowserEnabled: boolean;
  /**
   * Whether the connection's own `enableFileBrowser` override is what turns
   * browsing off, rather than the global setting (#9875). Absent reads as no.
   */
  connectionTurnsFileBrowserOff?: boolean;
  /** Registered connection types, for capability + display-label lookup. */
  connectionTypes: ConnectionTypeInfo[];
  /**
   * For a `remote-session` tab: the agent's entry for the session's type, or
   * `undefined` when the agent (or its type) is unknown.
   */
  agentTypeInfo?: ConnectionTypeInfo;
  /** For a `remote-session` tab: the id of the agent hosting it, when known. */
  agentId?: string;
  /**
   * For a `remote-session` tab: whether the agent's own File browser switch is
   * on (`agentFeatureEnabled`, #9472). Absent reads as on.
   */
  agentFileBrowserEnabled?: boolean;
  /**
   * For a `remote-desktop` tab: its file route as the tab resolved it
   * (`remoteDesktopFileRouteStore`), or `null`/`undefined` when unknown.
   */
  remoteDesktopRoute?: RemoteDesktopFilesStatus | null;
}

/**
 * Decide which placeholder to show while the File Browser is in mode `"none"`.
 * Mirrors the branches of the mode-sync effect in `FileBrowser.tsx`; it is only
 * consulted when that effect resolved to `"none"`.
 */
export function resolveFileBrowserPlaceholder(
  input: FileBrowserPlaceholderInput
): FileBrowserPlaceholder {
  const { hasActiveTab, contentType, connectionType } = input;
  if (!hasActiveTab || contentType === "settings") return { kind: "no-tab" };
  if (contentType === "transfer-view") return { kind: "transfer-view" };
  if (contentType === "remote-desktop") return remoteDesktopPlaceholder(input.remoteDesktopRoute);
  if (contentType === "editor") return { kind: "unavailable" };
  if (!connectionType) return { kind: "no-tab" };

  if (connectionType === "remote-session") {
    const info = input.agentTypeInfo;
    if (!info) return { kind: "unavailable" };
    if (!info.capabilities.fileBrowser) return { kind: "unsupported", typeLabel: info.displayName };
    if (input.agentFileBrowserEnabled === false && input.agentId) {
      return { kind: "agent-disabled", agentId: input.agentId };
    }
    return input.fileBrowserEnabled ? { kind: "unavailable" } : { kind: "disabled", by: "setting" };
  }

  const info = input.connectionTypes.find((ct) => ct.typeId === connectionType);
  if (info?.capabilities.fileBrowser) {
    if (!input.fileBrowserEnabled) {
      return {
        kind: "disabled",
        by: input.connectionTurnsFileBrowserOff ? "connection" : "setting",
      };
    }
    if (!input.sessionId) return { kind: "connecting" };
    return { kind: "unavailable" };
  }
  return { kind: "unsupported", typeLabel: info?.displayName ?? connectionType };
}

/** A remote desktop's placeholder, from its file route (#9288). */
function remoteDesktopPlaceholder(
  route: RemoteDesktopFilesStatus | null | undefined
): FileBrowserPlaceholder {
  if (route?.status === "ready") return { kind: "remote-files-ready", host: route.channel.host };
  if (route?.status === "unavailable") {
    return { kind: "remote-files-unavailable", reason: route.reason };
  }
  return { kind: "unavailable" };
}
