/**
 * Tauri command wrappers.
 */

import { rawAddress } from "@/utils/rawPath";
import { invoke } from "@tauri-apps/api/core";
import {
  SessionId,
  ConnectionConfig,
  RemoteAgentConfig,
  LogEntry,
  LineEnding,
} from "@/types/terminal";
import { XServerConsentDecision, XServerStatusReport } from "@/types/xserver";
import type { RemoteDesktopFileChannel } from "@/types/generated/RemoteDesktopFileChannel";
import type { WslDistributionListing } from "@/types/generated/WslDistributionListing";
import type { TrashReceipt } from "@/types/generated/TrashReceipt";
import type { TelnetCommand } from "@/types/generated/TelnetCommand";
import type { TestConnectionOutcome } from "@/types/generated/TestConnectionOutcome";
import type { RemoteDesktopUploadStarted } from "@/types/generated/RemoteDesktopUploadStarted";
import type { RemoteDesktopFileBrowser } from "@/types/generated/RemoteDesktopFileBrowser";
import type { FileAttributeOps } from "@/types/generated/FileAttributeOps";
import type { LocalDrive } from "@/types/generated/LocalDrive";
import type { VscodeEditCompleteEvent } from "@/types/generated/VscodeEditCompleteEvent";
import type { ResetCredentialStoreResult } from "@/types/generated/ResetCredentialStoreResult";
import type { ResetBackupInfo } from "@/types/generated/ResetBackupInfo";
import type { ChangeMasterPasswordError } from "@/types/generated/ChangeMasterPasswordError";
import type { SshNegotiatedAlgorithms } from "@/types/generated/SshNegotiatedAlgorithms";
import type { DirectoryFallback } from "@/types/generated/DirectoryFallback";
import type { SshAgentForwarding } from "@/types/generated/SshAgentForwarding";
import type { SerialPortAdvisory } from "@/types/generated/SerialPortAdvisory";
import type { ForegroundProgram } from "@/types/generated/ForegroundProgram";
import type { SerialLineAction } from "@/types/generated/SerialLineAction";
import type { SerialLineState } from "@/types/generated/SerialLineState";
import type { ReplacePreview } from "@/types/generated/ReplacePreview";
import type {
  ClipboardImageInfo,
  ClipboardImageStatus,
  MonitorRect,
  RemoteClipboardFile,
  RemoteDesktopCertPromptPayload,
  RemoteDesktopInput,
} from "@/types/remoteDesktop";
import type { RunLocation } from "@/types/tunnel";
import type { KillSignal, ProcessListQuery, ProcessListing } from "@/types/monitoring";
import type {
  BiometricUnlockError,
  BiometricUnlockStatus,
  CredentialStoreStatusInfo,
  OsAuthInfo,
  SwitchCredentialStoreResult,
  VaultConflictStrategy,
  VaultError,
  VaultImportPreview,
  VaultImportResult,
} from "@/types/credential";
import type {
  BackupExportOptions,
  BackupExportResult,
  BackupHeader,
  BackupRestorePreview,
  BackupRestoreRequest,
  BackupRestoreResult,
  OtherFileKind,
  RestoreSafetyNotice,
  RestoredStart,
  BackupSectionInfo,
} from "@/types/backup";
import type {
  AgentCrashNotice,
  AgentCrashReportRef,
  AgentCrashReports,
  AgentLogRef,
  AgentLogs,
  CrashReportNotice,
  DiagnosticsBundleEntry,
  DiagnosticsExportResult,
  LocalCrashReport,
} from "@/types/diagnostics";
import type { SpawnRequestPayload } from "@/services/events";
import { base64ToBytes, bytesToBase64 } from "@/services/events";
import { whenSessionInputOpen } from "@/services/sessionInputGate";
import { parseBackendError } from "@/utils/backendErrorCode";
import type { AgentConnectResult } from "@/types/generated/AgentConnectResult";
import type { AgentConnectionsData } from "@/types/generated/AgentConnectionsData";
import type { AgentCoordinatedUpdateResult } from "@/types/generated/AgentCoordinatedUpdateResult";
import type { AgentDeferredUpdateResult } from "@/types/generated/AgentDeferredUpdateResult";
import type { AgentDefinitionInfo } from "@/types/generated/AgentDefinitionInfo";
import type { AgentDeployConfig } from "@/types/generated/AgentDeployConfig";
import type { AgentDeployResult } from "@/types/generated/AgentDeployResult";
import type { AgentDockerContainersResult } from "@/types/generated/AgentDockerContainersResult";
import type { AgentSerialPortsResult } from "@/types/generated/AgentSerialPortsResult";
import type { SerialPortInfo } from "@/types/generated/SerialPortInfo";
import type { AgentFolderInfo } from "@/types/generated/AgentFolderInfo";
import type { AgentHostSessionInfo } from "@/types/generated/AgentHostSessionInfo";
import type { AgentHostSessionsResult } from "@/types/generated/AgentHostSessionsResult";
import type { AgentSessionInfo } from "@/types/generated/AgentSessionInfo";
import type { AgentSetupConfig } from "@/types/generated/AgentSetupConfig";
import type { AgentSetupResult } from "@/types/generated/AgentSetupResult";
import type { AppInfo } from "@/types/generated/AppInfo";
import type { ConnectedHost } from "@/types/generated/ConnectedHost";
import type { ConnectionCreateParams } from "@/types/generated/ConnectionCreateParams";
import type { ConnectionData } from "@/types/generated/ConnectionData";
import type { ConnectionImportResult } from "@/types/generated/ConnectionImportResult";
import type { ConnectionUpdateParams } from "@/types/generated/ConnectionUpdateParams";
import type { ContainerSpawn } from "@/types/generated/ContainerSpawn";
import type { DockerContainerInfo } from "@/types/generated/DockerContainerInfo";
import type { DragOutResult } from "@/types/generated/DragOutResult";
import type { DragOutSessionEntry } from "@/types/generated/DragOutSessionEntry";
import type { DragOutStagingDir } from "@/types/generated/DragOutStagingDir";
import type { DragOutStagingEntry } from "@/types/generated/DragOutStagingEntry";
import type { ElevatedWriteResult } from "@/types/generated/ElevatedWriteResult";
import type { FolderPasteEndpoint } from "@/types/generated/FolderPasteEndpoint";
import type { FolderPasteOperation } from "@/types/generated/FolderPasteOperation";
import type { FolderUpdateParams } from "@/types/generated/FolderUpdateParams";
import type { ImportError } from "@/types/generated/ImportError";
import type { ImportPreview } from "@/types/generated/ImportPreview";
import type { InterruptedFolderPaste } from "@/types/generated/InterruptedFolderPaste";
import type { LocalCopyStarted } from "@/types/generated/LocalCopyStarted";
import type { LocalSessionInfo } from "@/types/generated/LocalSessionInfo";
import type { RdpTrustedHost } from "@/types/generated/RdpTrustedHost";
import type { RdpTrustedCert } from "@/types/generated/RdpTrustedCert";
import type { RemoteArchInfo } from "@/types/generated/RemoteArchInfo";
import type { LocalAgentBinaryCheck } from "@/types/generated/LocalAgentBinaryCheck";
import type { SavedRemoteAgent } from "@/types/generated/SavedRemoteAgent";
import type { SessionLogStatus } from "@/types/generated/SessionLogStatus";
import type { ShellSpawn } from "@/types/generated/ShellSpawn";
import type { SpawnOptions } from "@/types/generated/SpawnOptions";
import type { SshKeyValidation } from "@/types/generated/SshKeyValidation";
import type { SshKeygenDefaults } from "@/types/generated/SshKeygenDefaults";
import type { GenerateSshKeyRequest } from "@/types/generated/GenerateSshKeyRequest";
import type { GeneratedSshKey } from "@/types/generated/GeneratedSshKey";
import type { SshKeyInstallOutcome } from "@/types/generated/SshKeyInstallOutcome";
import type { ScrollbackReplay } from "@/types/generated/ScrollbackReplay";
import type { SshTrustedHost } from "@/types/generated/SshTrustedHost";
import type { SshTrustedKey } from "@/types/generated/SshTrustedKey";
import type { SshKnownHostsReplacement } from "@/types/generated/SshKnownHostsReplacement";
import type { SshKnownHostsReplacePreview } from "@/types/generated/SshKnownHostsReplacePreview";
import type { TransferProgress } from "@/types/generated/TransferProgress";
import type { TransferQueueState } from "@/types/generated/TransferQueueState";
import type { NativeTrustAckError } from "@/types/generated/NativeTrustAckError";
import type { NativeTrustSnapshot } from "@/types/generated/NativeTrustSnapshot";
import type { ContainerRuntime, SpawnTarget } from "@/types/spawn";
import type {
  AppRestartReason,
  ClientPoint,
  QuitReason,
  TabHandoffRecord,
  WindowInfo,
  WindowLayoutReport,
  WindowRestorePayload,
} from "@/types/window";
import type { WorkspaceTabGroupDef, WorkspaceWindowGeometry } from "@/types/workspace";
import type {
  InstalledPlugin,
  InstallPluginResult,
  JsonValue,
  NativePluginTrust,
  PluginPackagePreview,
  PluginTrustInfo,
  PluginIndexResult,
  PluginUpdateCheckResult,
  TrustedPublisher,
} from "@/types/plugin";
import {
  SavedConnection,
  ConnectionFolder,
  ConnectionTypeInfo,
  SshConfigImportHost,
  SshConfigImportConnection,
  InventoryHost,
  MobaxtermConfigCandidate,
  MobaxtermImportPreview,
  PuttyImportPreview,
  LocatedKeyFile,
  HostKeySelection,
  HostKeyImportResult,
  FileEntry,
  FileListPage,
  Writability,
  AppSettings,
  ShellIntegrationStatus,
  ShellIntegrationSettings,
  AgentSettings,
  RecoveryWarning,
  AppModeInfo,
  ConfigFileStatus,
  ConfigMigrationResult,
  UpdateInfo,
} from "@/types/connection";

export type { ConnectionTypeInfo };

// Command DTOs generated from their Rust source via ts-rs (#3088).
export type {
  AgentConnectionsData,
  AgentCoordinatedUpdateResult,
  AgentDeferredUpdateResult,
  AgentDefinitionInfo,
  AgentDeployConfig,
  AgentDeployResult,
  AgentFolderInfo,
  AgentHostSessionInfo,
  AgentHostSessionsResult,
  AgentSessionInfo,
  AgentSetupConfig,
  AgentSetupResult,
  AppInfo,
  ConnectedHost,
  ContainerSpawn,
  DragOutResult,
  DragOutSessionEntry,
  DragOutStagingDir,
  DragOutStagingEntry,
  ElevatedWriteResult,
  FolderPasteEndpoint,
  FolderPasteOperation,
  ImportError,
  InterruptedFolderPaste,
  LocalAgentBinaryCheck,
  LocalSessionInfo,
  RdpTrustedHost,
  RdpTrustedCert,
  RemoteArchInfo,
  SavedRemoteAgent,
  SessionLogStatus,
  ShellSpawn,
  SpawnOptions,
  SshKeyValidation,
  SshTrustedHost,
  SshTrustedKey,
  SshKeygenDefaults,
  GenerateSshKeyRequest,
  GeneratedSshKey,
  SshKeyInstallOutcome,
};

// --- Terminal / session commands ---

/** Get the list of available connection types with their schemas. */
export async function getConnectionTypes(): Promise<ConnectionTypeInfo[]> {
  return await invoke<ConnectionTypeInfo[]>("get_connection_types");
}

/**
 * Re-detect what the form of `typeId` lists on this computer — the installed
 * WSL distributions, the local shells — and return the updated connection
 * types (#6991).
 */
export async function rescanConnectionType(typeId: string): Promise<ConnectionTypeInfo[]> {
  return await invoke<ConnectionTypeInfo[]>("rescan_connection_type", { typeId });
}

/**
 * Create a new connection session (type-agnostic).
 *
 * `spawned` marks a CLI/context-menu spawn session (#1446, #1466) so the backend
 * records it on the session registry — the source of truth the Open Connections
 * panel groups "Spawned Containers" from, surviving a tab close.
 *
 * `resilientReconnect` carries the tab's `isResilientReconnectTab` determination
 * (#2439) so the backend can fold a genuine drop server-side as `session.reconnect`
 * (resilient) vs `session.dropped` (non-resilient), converging with the client. It
 * is also the gate on the backend reconnect redrive: the backend retains the tab's
 * connection request as redrive-eligible only when `resilientReconnect` is true
 * (#2454), and the backend redrive is the sole reconnect authority (the client
 * reconnect engine was deleted, #2558).
 *
 * `unattended` marks a connect with nobody at the keyboard — a scheduled run
 * connecting a saved target (#3527). The backend then never prompts: an
 * untrusted host key or a keyboard-interactive round fails fast with the typed
 * `host_key_untrusted` / `interaction_required` code. Direct connections only.
 * Sent only when set, so the ordinary payload is unchanged.
 *
 * `savedConnectionId` names the saved connection the session is opened for
 * (#3876). The backend binds the session to it, so a file transfer on the
 * session can be resumed after the session is gone (e.g. after a restart) —
 * through a session reopened for the same connection, or with the secret
 * re-sourced from the unlocked credential store. Sent only when set.
 */
export async function createConnection(
  typeId: string,
  settings: Record<string, unknown>,
  agentId?: string,
  connectId?: string,
  spawned?: boolean,
  resilientReconnect?: boolean,
  unattended?: boolean,
  savedConnectionId?: string
): Promise<SessionId> {
  return await invoke<string>("create_connection", {
    typeId,
    settings,
    agentId: agentId ?? null,
    connectId: connectId ?? null,
    spawned: spawned ?? false,
    resilientReconnect: resilientReconnect ?? false,
    ...(unattended ? { unattended: true } : {}),
    ...(savedConnectionId ? { savedConnectionId } : {}),
  });
}

/**
 * Test (validate) a connection configuration **without saving it or opening a
 * live session**. Establishes the connection to verify reachability +
 * credentials, then tears it down immediately — nothing is persisted and no tab
 * is opened.
 *
 * Resolves with what the test learned — for RDP the security the server
 * negotiated (#9119) — when the connection was successfully established (and
 * torn down); rejects with the structured IPC error envelope on failure, whose machine
 * `code` classifies the reason (`auth_failed`, `unreachable`, …) — decode it
 * with {@link parseBackendError} / {@link backendErrorMessage}.
 *
 * Pass a UNIQUE per-attempt `connectId` (e.g. `test:${crypto.randomUUID()}`) to
 * make a hung test abortable via {@link cancelConnecting} (#952).
 *
 * `reviewCert` (#4510) makes an RDP test interactive: a certificate the trust
 * store does not trust yet raises `connection-test-cert-prompt` for this
 * `connectId` instead of failing as "not trusted". Leave it off for any
 * unattended caller.
 */
async function testConnection(
  typeId: string,
  settings: Record<string, unknown>,
  agentId?: string,
  connectId?: string,
  reviewCert = false,
  connectionName?: string
): Promise<TestConnectionOutcome> {
  const name = connectionName?.trim();
  const outcome = await invoke<TestConnectionOutcome | null | undefined>("test_connection", {
    typeId,
    settings,
    agentId: agentId ?? null,
    connectId: connectId ?? null,
    reviewCert,
    ...(name ? { connectionName: name } : {}),
  });
  return outcome ?? { security: null };
}

/** Options for {@link testTerminal}. */
export interface TestTerminalOptions {
  /**
   * Let the user review an untrusted RDP certificate during the test (#4510).
   * Requires a `connectId`; unattended callers leave it off.
   */
  reviewCert?: boolean;
  /**
   * The name the editor shows for the connection under test (#5943): an SSH
   * host-key prompt the test raises names it. Sent only when set.
   */
  connectionName?: string;
}

/**
 * The settings an agent (`remote-session`) tab's session is created with.
 * The agent's serial backend reads the port as `port` only (#6970); a tab
 * config written before that, or restored from one, may still carry it as
 * `serialPort`, so it is sent as `port` — a `port` already there wins.
 */
export function agentSessionSettings(
  sessionType: string,
  settings: Record<string, unknown>
): Record<string, unknown> {
  if (sessionType !== "serial" || !("serialPort" in settings)) return settings;
  const { serialPort, ...rest } = settings;
  if (typeof rest.port === "string" && rest.port !== "") return rest;
  return typeof serialPort === "string" ? { ...rest, port: serialPort } : rest;
}

/**
 * Test a {@link ConnectionConfig} without saving it — the {@link createTerminal}
 * analogue for validation. Routes an agent (`remote-session`) config to
 * its `agentId` + `sessionType` exactly as {@link createTerminal} does; a direct
 * config tests its `type` + `config`. See {@link testConnection}.
 */
export async function testTerminal(
  config: ConnectionConfig,
  connectId?: string,
  options: TestTerminalOptions = {}
): Promise<TestConnectionOutcome> {
  const reviewCert = options.reviewCert ?? false;
  const { connectionName } = options;
  if (config.type === "remote-session") {
    const { agentId, sessionType, ...rest } = config.config as {
      agentId: string;
      sessionType: string;
      [key: string]: unknown;
    };
    return await testConnection(
      sessionType,
      agentSessionSettings(sessionType, rest),
      agentId,
      connectId,
      reviewCert,
      connectionName
    );
  }
  return await testConnection(
    config.type,
    config.config,
    undefined,
    connectId,
    reviewCert,
    connectionName
  );
}

/**
 * Deliver the user's verdict on a Test connection's certificate review
 * (#4510). `accept` lets the test continue to the credential check;
 * `remember` also trusts the certificate for the host, exactly like "Accept
 * for host" on a real connect. Resolves `false` when the test was no longer
 * waiting (the review timed out or the test was cancelled).
 */
export async function testConnectionCertDecision(
  connectId: string,
  accept: boolean,
  remember: boolean
): Promise<boolean> {
  return (
    (await invoke<boolean>("test_connection_cert_decision", { connectId, accept, remember })) ??
    false
  );
}

/**
 * Cancel a session that is still connecting, identified by the `connectId`
 * passed to {@link createTerminal}. Aborts the in-flight handshake promptly
 * instead of waiting out the connect timeout (#952). No-op if the connect
 * already finished. Returns whether a connecting session was found.
 */
export async function cancelConnecting(connectId: string): Promise<boolean> {
  return await invoke<boolean>("cancel_connecting", { connectId });
}

/**
 * Start a live probe of an SSH connection's full path (jump-host hops + target)
 * for the "Show Connection Path" popover (#962).
 *
 * `settings` is the SSH connection's config object (`connection.config.config`).
 * Per-hop status streams back as `jump-host-hop-status` events and a
 * `jump-host-probe-complete` event closes the run, both keyed by `probeId` — use
 * {@link onJumpHostHopStatus} / {@link onJumpHostProbeComplete} to receive them.
 * Cancel an in-flight probe with {@link cancelConnectionPathProbe}.
 */
export async function probeConnectionPath(
  probeId: string,
  settings: Record<string, unknown>
): Promise<void> {
  await invoke("probe_connection_path_cmd", { probeId, settings });
}

/**
 * Cancel an in-flight connection-path probe by its `probeId` (fired when the
 * "Show Connection Path" popover closes). No-op if the probe already finished.
 * Returns whether a probe was active.
 */
export async function cancelConnectionPathProbe(probeId: string): Promise<boolean> {
  return await invoke<boolean>("cancel_connection_path_probe", { probeId });
}

/**
 * Read the user's `~/.ssh/config` (plus any `Include`d files) and return the
 * hosts that declare a `ProxyJump`, with each hop resolved to editor-shaped
 * {@link SshConfigImportHost}s (#1702). A missing or empty config is an empty
 * list; one that exists but cannot be read or parsed rejects with the reason
 * (#9360).
 */
export async function importSshConfigHosts(): Promise<SshConfigImportHost[]> {
  return await invoke<SshConfigImportHost[]>("import_ssh_config_hosts");
}

/**
 * Read the user's `~/.ssh/config` (plus any `Include`d files) and return every
 * concrete `Host` alias as a whole, editor-shaped {@link SshConfigImportConnection}
 * — direct hosts and hosts behind a `ProxyJump` alike (#1722). A missing or
 * empty config is an empty list; an unreadable one rejects with the reason (#9360).
 */
export async function importSshConfigConnections(): Promise<SshConfigImportConnection[]> {
  return await invoke<SshConfigImportConnection[]>("import_ssh_config_connections");
}

/**
 * Parse the CSV / simple inventory file at `path` into importable {@link
 * InventoryHost} rows for bulk fleet onboarding (#1961). Unlike the SSH-config
 * importer, the user explicitly picks this file, so a read/parse failure
 * rejects (the caller toasts it) rather than degrading to an empty list.
 */
export async function importInventoryHosts(path: string): Promise<InventoryHost[]> {
  return await invoke<InventoryHost[]>("import_inventory_hosts", { path });
}

/**
 * Find MobaXterm configurations on this machine (#4850). Windows-only on the
 * backend (installed edition under `%APPDATA%`, Documents folders); every other
 * OS — and a missing install — resolves to an empty list, never an error.
 */
export async function discoverMobaxtermConfigs(): Promise<MobaxtermConfigCandidate[]> {
  return await invoke<MobaxtermConfigCandidate[]>("discover_mobaxterm_configs");
}

/**
 * Parse the MobaXterm configuration (`MobaXterm.ini` or a `.mxtsessions`
 * export) at `path` into an import preview (#4850). The user picked or
 * confirmed the file, so a read failure rejects (the dialog shows it).
 */
export async function previewMobaxtermImport(path: string): Promise<MobaxtermImportPreview> {
  return await invoke<MobaxtermImportPreview>("preview_mobaxterm_import", { path });
}

/**
 * Trust the MobaXterm host keys the user opted in to (#4852). The backend
 * re-reads `path` and re-validates each selection, importing only keys that
 * still match the previewed fingerprint and have no conflicting trusted key.
 */
export async function importMobaxtermHostKeys(
  path: string,
  selections: HostKeySelection[]
): Promise<HostKeyImportResult> {
  return await invoke<HostKeyImportResult>("import_mobaxterm_host_keys", { path, selections });
}

/**
 * Count the saved PuTTY sessions on this computer (#6583). Windows-only on the
 * backend (PuTTY's registry key); every other OS — and a machine without
 * PuTTY — resolves to 0, never an error.
 */
export async function discoverPuttySessions(): Promise<number> {
  return await invoke<number>("discover_putty_sessions");
}

/**
 * Preview PuTTY's saved sessions and host keys (#6583): from the `.reg` export
 * at `path`, or from this computer's registry when `path` is null. A read
 * failure rejects (the dialog shows it).
 */
export async function previewPuttyImport(path: string | null): Promise<PuttyImportPreview> {
  return await invoke<PuttyImportPreview>("preview_putty_import", { path });
}

/**
 * Find the imported key files `paths` by file name in `folder` (#7196), for
 * the import preview's "Look for them in…". Only checks that a file of that
 * name exists there; returns one entry per path that was found.
 */
export async function locateImportKeyFiles(
  folder: string,
  paths: string[]
): Promise<LocatedKeyFile[]> {
  return await invoke<LocatedKeyFile[]>("locate_import_key_files", { folder, paths });
}

/**
 * Trust the PuTTY host keys the user opted in to (#6583), from the same source
 * as the preview (`null` = this computer's registry). The backend re-reads the
 * source and re-validates every selection, as for MobaXterm.
 */
export async function importPuttyHostKeys(
  path: string | null,
  selections: HostKeySelection[]
): Promise<HostKeyImportResult> {
  return await invoke<HostKeyImportResult>("import_putty_host_keys", { path, selections });
}

/**
 * Create a new terminal session from a ConnectionConfig.
 *
 * For `remote-session` type: extracts `agentId` and `sessionType` from config
 * and forwards the rest as settings. For other types: passes config directly.
 *
 * `connectId` (when provided) lets the caller cancel a still-connecting session
 * via {@link cancelConnecting}. Pass a UNIQUE per-attempt id (e.g.
 * `${tabId}:${retryCount}`), not the bare tab id: overlapping retry/reconnect
 * attempts for the same tab must not share an id, or a stale attempt's cancel
 * would abort a newer in-flight connect (#1125).
 *
 * `spawned` marks a CLI/context-menu spawn session (#1446, #1466) so the backend
 * records the spawned origin on the session registry (the Open Connections panel
 * groups from it, surviving a tab close). Spawn sessions are never
 * `remote-session`, so the flag only applies to the local path.
 *
 * `resilientReconnect` is the tab's resilient-reconnect determination (#2439),
 * forwarded to the backend so a genuine drop is folded server-side as
 * `session.reconnect` vs `session.dropped`. Both the direct and `remote-session`
 * (agent) paths forward it: an agent tab becomes resilient once the agent
 * reconnect redrive is activated (#2476), and the backend only retains a tab's
 * request for the redrive when it is `resilient` (see `session/manager.rs`).
 *
 * Backend-reattach is always requested (see {@link createConnection}); the backend
 * only retains a tab's request for the redrive when `resilientReconnect` is true.
 * Agent sessions are never spawn-origin, so `spawned` is not forwarded on the
 * `remote-session` path.
 *
 * `unattended` (#3527) requests a never-prompting connect; see
 * {@link createConnection}. It is direct-only, so the `remote-session` path
 * refuses it rather than connect an agent session that could prompt.
 *
 * `savedConnectionId` (#3876) names the saved connection the tab was opened
 * from, so its file transfers can be resumed after the session is gone; see
 * {@link createConnection}. Forwarded on the direct path only — an agent
 * session's transfers do not relaunch through a saved connection.
 */
export async function createTerminal(
  config: ConnectionConfig,
  connectId?: string,
  spawned?: boolean,
  resilientReconnect?: boolean,
  unattended?: boolean,
  savedConnectionId?: string
): Promise<SessionId> {
  if (config.type === "remote-session") {
    const { agentId, sessionType, ...rest } = config.config as {
      agentId: string;
      sessionType: string;
      [key: string]: unknown;
    };
    return await createConnection(
      sessionType,
      agentSessionSettings(sessionType, rest),
      agentId,
      connectId,
      undefined,
      resilientReconnect,
      unattended
    );
  }
  return await createConnection(
    config.type,
    config.config,
    undefined,
    connectId,
    spawned,
    resilientReconnect,
    unattended,
    savedConnectionId
  );
}

/**
 * Resolve a directory-mount container spawn into Docker session settings
 * (#1446/#1447). Given a spawn `location` (and optional triggering `entryId` +
 * image / mount overrides), returns the Docker settings + tab title used to open
 * a "new container" tab with the target directory bind-mounted. When no explicit
 * image / mount is given, the backend honors the saved per-entry preference of
 * the entry addressed by `entryId` before falling back to the built-in defaults.
 *
 * `runtime` pins Docker or Podman — the Session Picker's choice (#1366).
 * Omit it to keep the pre-picker behaviour of auto-detecting whichever runtime
 * is installed.
 */
export async function resolveContainerSpawn(
  location: string,
  entryId?: string,
  containerImage?: string,
  containerMount?: string,
  runtime?: ContainerRuntime
): Promise<ContainerSpawn> {
  return await invoke<ContainerSpawn>("resolve_container_spawn", {
    location,
    entryId,
    containerImage,
    containerMount,
    runtime: runtime ?? null,
  });
}

/**
 * Resolve an external local/WSL/SSH spawn into the correct backend session
 * settings (#1365 local, #1511 WSL/SSH). Dispatches on `kind`:
 *
 * - **local** — the resolved working directory becomes a local shell's
 *   `startingDirectory` (folder → itself, file → parent, missing → home).
 * - **wsl** — a `wsl` session at the `/mnt/`-converted path, distribution from
 *   the saved WSL connection (`connection`) or the system default distro.
 * - **ssh** — the saved SSH connection (`connection`) opened verbatim, with the
 *   target path returned as `cdPath` to `cd` into after connect.
 *
 * `shell` names the specific target within the `kind` — a local shell name, or a
 * WSL distribution — as chosen in the Session Picker (#1366). It outranks
 * the `connection` / system-default fallbacks. Omit it to keep the pre-picker
 * behaviour of opening the system default.
 *
 * Rejects (throws) an SSH/WSL spawn that cannot be resolved to a
 * connection/distribution, so the caller can surface an error toast.
 */
export async function resolveShellSpawn(
  location?: string,
  connection?: string,
  entryId?: string,
  kind?: string,
  shell?: string
): Promise<ShellSpawn> {
  return await invoke<ShellSpawn>("resolve_shell_spawn", {
    location,
    connection,
    entryId,
    kind,
    shell: shell ?? null,
  });
}

/**
 * Drain the cold-start pending spawn, if any (#1365). A freshly-launched
 * instance parks a spawn handed to it before the UI was ready; the frontend
 * calls this once its `spawn-request` subscription is registered to pick it up.
 * Returns `null` when nothing is pending.
 */
export async function takePendingSpawn(): Promise<SpawnRequestPayload | null> {
  return await invoke<SpawnRequestPayload | null>("take_pending_spawn");
}

// ── Multi-window foundation (#1900) ───────────────────────────────────────

/**
 * Open a new native window loading the same frontend bundle. When a hand-off
 * record is supplied, it is queued for the new window to drain on boot; when a
 * restore payload is supplied, its tab groups are queued for the new window to
 * hydrate on boot (multi-window restore, #1925). Returns the new window's unique
 * label. With a `dropPoint` (a tab torn off this window there, #7059) the new
 * window opens under that point, sized like this one and kept on screen.
 */
export async function openWindow(
  handoff?: TabHandoffRecord,
  restore?: WindowRestorePayload,
  dropPoint?: ClientPoint,
  geometry?: WorkspaceWindowGeometry
): Promise<string> {
  return await invoke<string>("open_window", {
    handoff: handoff ?? null,
    restore: restore ?? null,
    dropPoint: dropPoint ?? null,
    geometry: geometry ?? null,
  });
}

/**
 * Put this window back at its saved position and size (#7057), clamped onto a
 * connected monitor; a window saved maximized is maximized again.
 */
export async function restoreWindowGeometry(geometry: WorkspaceWindowGeometry): Promise<void> {
  await invoke("restore_window_geometry", { geometry });
}

/**
 * The label of the other termiHub window under `point` (a tab's release point
 * in this window's viewport), or `null` for empty desktop (#7059).
 */
export async function windowAtDropPoint(point: ClientPoint): Promise<string | null> {
  return await invoke<string | null>("window_at_drop_point", { x: point.x, y: point.y });
}

/**
 * Move this window so `point` (in its viewport) sits over its tab strip, kept
 * on screen (#7059): tearing off a secondary window's only tab moves the window.
 */
export async function moveWindowToDropPoint(point: ClientPoint): Promise<void> {
  await invoke("move_window_to_drop_point", { x: point.x, y: point.y });
}

/**
 * Claim a session for the *calling* window (grant side of the ownership
 * handshake). Returns the previous owner's label, if any.
 */
export async function claimSession(sessionId: string): Promise<string | null> {
  return await invoke<string | null>("claim_session", { sessionId });
}

/** Release a session from the *calling* window. No-op unless it is the owner. */
export async function releaseSession(sessionId: string): Promise<boolean> {
  return await invoke<boolean>("release_session", { sessionId });
}

/**
 * A snapshot of the full `session_id → owning_window_label` map (#1926).
 *
 * The Open Connections panel reads this when it opens to stamp each session row
 * with an owning-window badge. Only claimed sessions (e.g. moved between windows)
 * appear; an unclaimed session has no entry.
 */
export async function listSessionOwners(): Promise<Record<string, string>> {
  return await invoke<Record<string, string>>("list_session_owners");
}

/**
 * Bring the window addressed by `label` to the foreground (#1926) — the "focus
 * owning window" affordance in the Open Connections panel. A label whose window
 * has since closed is a no-op.
 */
export async function focusWindow(label: string): Promise<void> {
  await invoke("focus_window", { label });
}

/**
 * Tell the backend the *calling* window agrees to a pending app quit (#4296):
 * it has nothing to lose, or the user chose "Quit" in its decision dialog. The
 * app exits once every window has agreed.
 */
export async function quitWindowReady(): Promise<void> {
  await invoke("quit_window_ready");
}

/**
 * Tell the backend the *calling* window is showing the quit decision dialog
 * (#4296), so the quit waits for the user instead of timing the window out.
 */
export async function quitWindowPrompting(): Promise<void> {
  await invoke("quit_window_prompting");
}

/**
 * Tell the backend the *calling* window's app-quit listener is registered
 * (#5106). Resolves `true` when a quit is already waiting on this window: its
 * request was emitted before the listener existed, so the window answers now.
 */
export async function quitWindowListening(): Promise<boolean> {
  return await invoke<boolean>("quit_window_listening");
}

/**
 * Quit termiHub (#7187): the same path as macOS Cmd+Q (#4296), so every window
 * answers one "Quit termiHub?" decision. Windows/Linux reach it from the gear
 * menu and the command palette.
 */
export async function requestAppQuit(): Promise<void> {
  await invoke("request_app_quit");
}

/**
 * Make the calling window's native title bar follow the app theme (#7187).
 * `colorScheme` `null` follows the OS (the "System" theme); `background` is the
 * theme's `#rrggbb` background, painted while the window resizes.
 */
export async function setWindowAppearance(
  colorScheme: "dark" | "light" | null,
  background: string
): Promise<void> {
  await invoke("set_window_appearance", { colorScheme, background });
}

/** Set the calling window's title (#7187). */
export async function setWindowTitle(title: string): Promise<void> {
  await invoke("set_window_title", { title });
}

/**
 * Why every window is asked right now (#8569): an app quit, or a restart that
 * termiHub starts. The window words its close decision dialog with it.
 */
export async function quitRequestReason(): Promise<QuitReason> {
  return await invoke<QuitReason>("quit_request_reason");
}

/**
 * The window that shows the one quit dialog of the pending quit or restart
 * (#9150), or `null` while nothing is pending. Every other window sends it
 * what it would lose instead of raising a dialog of its own.
 */
export async function quitLeadWindow(): Promise<string | null> {
  return await invoke<string | null>("quit_lead_window");
}

/**
 * Ask every window whether termiHub may restart for `reason` (#8569), with the
 * question a quit asks. Resolves `true` once every window agreed (at once when
 * nothing would be lost) and `false` when the user cancelled. It never
 * restarts the app itself.
 */
export async function requestRestartConsent(reason: AppRestartReason): Promise<boolean> {
  return await invoke<boolean>("request_restart_consent", { reason });
}

/**
 * Restart termiHub (#9370). Call only after {@link requestRestartConsent}
 * resolved `true` for `"restartToRecover"`; rejects when the relaunch failed.
 */
export async function restartApp(): Promise<void> {
  await invoke("restart_app");
}

/** Cancel a pending app quit (#4296); every window drops its quit dialog. */
export async function cancelQuit(): Promise<void> {
  await invoke("cancel_quit");
}

/** List all currently open windows, each with its last-reported tab count. */
export async function listWindows(): Promise<WindowInfo[]> {
  return await invoke<WindowInfo[]>("list_windows");
}

/**
 * Report the *calling* window's current tab count and active tab title so
 * other windows' "Move to window ▸" pickers can show a live "N tabs" hint
 * (#1910) and the active tab that tells the windows apart (#8681). Nudges
 * every window with `windows-changed` so an open picker refreshes.
 */
export async function reportWindowTabCount(
  count: number,
  activeTabTitle: string | null = null
): Promise<void> {
  await invoke("report_window_tab_count", { count, activeTabTitle });
}

/**
 * Take (and clear) the hand-off records queued for the *calling* window — the
 * destination window's drain on boot / on a `window-handoff` nudge.
 */
export async function takePendingHandoffs(): Promise<TabHandoffRecord[]> {
  return await invoke<TabHandoffRecord[]>("take_pending_handoffs");
}

/**
 * Queue a hand-off record for an already-open window and nudge every window to
 * drain its queue (global `window-handoff` event).
 */
export async function sendHandoffToWindow(
  targetLabel: string,
  handoff: TabHandoffRecord
): Promise<void> {
  await invoke("send_handoff_to_window", { targetLabel, handoff });
}

/**
 * Report this window's captured layout slice to the multi-window aggregation
 * authority (#1925) so the main window can assemble the full persisted document
 * it cannot see across the JS-context boundary.
 */
export async function reportWindowLayout(
  tabGroups: WorkspaceTabGroupDef[],
  activeGroupIndex: number
): Promise<void> {
  await invoke("report_window_layout", { tabGroups, activeGroupIndex });
}

/**
 * Every open window's reported layout slice, main-window-first — the main window
 * assembles the full multi-window last-session / workspace document from these
 * (#1925).
 */
export async function collectWindowLayouts(): Promise<WindowLayoutReport[]> {
  return await invoke<WindowLayoutReport[]>("collect_window_layouts");
}

/**
 * Whether this window is the one that saves the last session (#7303): the main
 * window while it exists, otherwise the oldest surviving window. The backend
 * elects it, so two windows never both hold the role.
 */
export async function isSessionSaver(): Promise<boolean> {
  return await invoke<boolean>("is_session_saver");
}

/**
 * Take (and clear) the tab groups this window should hydrate on boot when it was
 * spawned by a multi-window restore (#1925). `null` for a window that was not
 * restore-spawned.
 */
export async function takePendingWindowRestore(): Promise<WindowRestorePayload | null> {
  return await invoke<WindowRestorePayload | null>("take_pending_window_restore");
}

/** A session's scrollback for a repaint. */
export interface SessionScrollback {
  data: Uint8Array;
  /**
   * Where `data` ends in the session's output stream: live output of the same
   * `epoch` before this position is already part of it (#5990).
   */
  endOffset: number;
  epoch: number;
  /** `data` is empty, but the session's history is on its way as live output. */
  coming: boolean;
}

function decodeScrollback({ data, ...end }: ScrollbackReplay): SessionScrollback {
  return { data: base64ToBytes(data), ...end };
}

/**
 * Fetch a session's captured scrollback so a freshly-created xterm in a
 * destination window can repaint history after a re-parent. Empty when nothing
 * has been captured or the session is unknown.
 *
 * The backend ships the bytes as a compact base64 string over IPC (instead of a
 * JSON number-array — ~4–6x wire bloat plus a per-byte array allocation on a
 * buffer that can reach the 1 MiB ring-buffer ceiling); this wrapper decodes
 * them so callers still get raw bytes, byte-for-byte including high/non-UTF8
 * bytes.
 */
export async function replaySessionScrollback(sessionId: string): Promise<SessionScrollback> {
  return decodeScrollback(
    await invoke<ScrollbackReplay>("replay_session_scrollback", { sessionId })
  );
}

/**
 * Enumerate the spawn targets the Session Picker can offer (#1366).
 * Called when the picker opens so it reflects the host's live state — shells,
 * WSL distributions and the images of whichever container runtimes respond.
 */
export async function listSpawnOptions(): Promise<SpawnOptions> {
  return await invoke<SpawnOptions>("list_spawn_options");
}

/**
 * Send input data to a terminal session.
 *
 * Ordered behind the session's pending PTY resize (#4942): while the terminal
 * has adopted a grid the PTY does not have yet, the input waits (bounded) so the
 * shell echoes it at the width the terminal shows. See `sessionInputGate`.
 */
export async function sendInput(sessionId: SessionId, data: string): Promise<void> {
  await whenSessionInputOpen(sessionId, () => invoke("send_input", { sessionId, data }));
}

/**
 * Set the line ending applied to a session's interactive input (Enter / paste).
 * The backend normalizes all input on `send_input` to this ending.
 */
export async function setSessionLineEnding(
  sessionId: SessionId,
  lineEnding: LineEnding
): Promise<void> {
  await invoke("set_session_line_ending", { sessionId, lineEnding });
}

/**
 * **Send now** for an initial command held because the shell never announced
 * its prompt (#5509), or a held shell-integration setup (#5512; the setup goes
 * first, then the command). Returns whether anything was held; `false` means
 * it already went out (or the session is gone), and nothing was typed.
 */
export async function sendHeldInitialCommand(sessionId: SessionId): Promise<boolean> {
  return (await invoke<boolean>("send_held_initial_command", { sessionId })) ?? false;
}

/**
 * Start writing a session's output to a file (#1960).
 *
 * When `path` is omitted the backend creates a new `<name>-<timestamp>.log`
 * under the platform log directory, named after `name` (the tab's title), or
 * the session's built title without it, and never shared with another session
 * (#10232). When `timestamps` is true each line is prefixed with a wall-clock
 * stamp. Resolves to the transcript path actually used.
 */
export async function sessionLoggingStart(
  sessionId: SessionId,
  path?: string,
  timestamps?: boolean,
  name?: string
): Promise<string> {
  return await invoke<string>("session_logging_start", { sessionId, path, timestamps, name });
}

/**
 * Stop writing a session's output to a file (#1960). Resolves to the transcript
 * path if logging was active, else `null`.
 */
export async function sessionLoggingStop(sessionId: SessionId): Promise<string | null> {
  return await invoke<string | null>("session_logging_stop", { sessionId });
}

/** Current logging status for a session, or `null` when not logging (#1960). */
export async function sessionLoggingStatus(sessionId: SessionId): Promise<SessionLogStatus | null> {
  return await invoke<SessionLogStatus | null>("session_logging_status", { sessionId });
}

/**
 * Pause or resume a session's output stream (#4307). The terminal
 * pauses when xterm.js falls too far behind and resumes once it has drained;
 * while paused the backend stops reading the session's output. Input is not
 * affected.
 */
export async function setTerminalOutputPaused(
  sessionId: SessionId,
  paused: boolean
): Promise<void> {
  await invoke("set_terminal_output_paused", { sessionId, paused });
}

/** Resize a terminal session */
export async function resizeTerminal(
  sessionId: SessionId,
  cols: number,
  rows: number
): Promise<void> {
  await invoke("resize_terminal", { sessionId, cols, rows });
}

/**
 * Close a terminal session.
 *
 * `intentional` tags a user-initiated kill (the Open Connections panel's kill
 * actions) as opposed to a tab close or resource cleanup. It is the kill-intent
 * signal the backend uses to classify the terminal's end as *killed* rather than
 * *dropped* and fold the graceful `session.disconnect` transition server-side
 * (#2439, part of #2205). Defaults to `false` for a normal, non-kill close.
 */
export async function closeTerminal(sessionId: SessionId, intentional = false): Promise<void> {
  await invoke("close_terminal", { sessionId, intentional });
}

/**
 * Explicitly **reclaim** a tab whose agent session another desktop took over
 * (single-attach): a takeover attach that evicts the other desktop. The
 * backend folds the tab's region entry `evicted → connected` on success.
 */
export async function reclaimSession(tabId: string): Promise<void> {
  await invoke("reclaim_session", { tabId });
}

// --- Remote-desktop (graphical) commands (#1680) ---

/**
 * Open a graphical remote-desktop session for a connection type (`mock-remote-desktop`,
 * `vnc`, `rdp`, …). Returns the new graphical session id. Frames/cursor/state
 * arrive via the `remote-desktop-*` events.
 *
 * `savedConnectionId` names the saved connection the tab was opened from
 * (#4205): the backend binds the session to it, so the session's file
 * side-channel transfers are persisted and — after a restart — resume once a
 * session of the same connection is active again. Sent only when set.
 *
 * The backend bounds the connect by the connection's connect timeout (#4298).
 * `connectId` makes it cancellable while still connecting, via
 * {@link remoteDesktopCancelConnect} with the same id. Sent only when set.
 */
export async function remoteDesktopConnect(
  typeId: string,
  settings: Record<string, unknown>,
  savedConnectionId?: string,
  connectId?: string
): Promise<SessionId> {
  return await invoke<string>("remote_desktop_connect", {
    typeId,
    settings,
    ...(savedConnectionId ? { savedConnectionId } : {}),
    ...(connectId ? { connectId } : {}),
  });
}

/**
 * Abort a still-connecting graphical session by the `connectId` its
 * {@link remoteDesktopConnect} carried (#4298). The pending connect then
 * rejects with "Connection cancelled". Resolves to whether a connect with that
 * id was still in flight.
 */
export async function remoteDesktopCancelConnect(connectId: string): Promise<boolean> {
  return await invoke<boolean>("remote_desktop_cancel_connect", { connectId });
}

/**
 * Skip the rest of a graphical session's auto-reconnect backoff and re-dial
 * now (#9388): the reconnecting overlay's Retry now. A no-op while no backoff
 * wait is running.
 */
export async function remoteDesktopRetryReconnectNow(sessionId: SessionId): Promise<void> {
  await invoke("remote_desktop_retry_reconnect_now", { sessionId });
}

/**
 * Request a new session resolution in pixels (Match Window / dynamic resize).
 * `scalePercent` is the client's display scale (200 on a Retina screen); an
 * RDP server scales its UI by it, other protocols ignore it (#6928).
 */
export async function remoteDesktopResize(
  sessionId: SessionId,
  width: number,
  height: number,
  scalePercent?: number
): Promise<void> {
  await invoke("remote_desktop_resize", {
    sessionId,
    width,
    height,
    ...(scalePercent !== undefined ? { scalePercent } : {}),
  });
}

/**
 * Ask the backend to re-emit a full framebuffer frame (#1904).
 *
 * Invoked when a graphical tab is moved into another window: the destination
 * canvas is blank until the next full frame, so this forces a prompt repaint
 * instead of waiting for the protocol's next natural keyframe.
 */
export async function remoteDesktopRequestFullFrame(sessionId: SessionId): Promise<void> {
  await invoke("remote_desktop_request_full_frame", { sessionId });
}

/**
 * The session's monitors in framebuffer coordinates (#3696) — one per remote
 * monitor; empty for a single-monitor session.
 */
export async function remoteDesktopMonitorLayout(sessionId: SessionId): Promise<MonitorRect[]> {
  return await invoke<MonitorRect[]>("remote_desktop_monitor_layout", { sessionId });
}

/**
 * Replace the session's monitor layout at runtime (#3696). The backend
 * normalizes it; ownership-gated like a resize.
 */
export async function remoteDesktopSetMonitorLayout(
  sessionId: SessionId,
  monitors: MonitorRect[]
): Promise<void> {
  await invoke("remote_desktop_set_monitor_layout", { sessionId, monitors });
}

/** Forward a protocol-agnostic input event (key / pointer / wheel). */
export async function remoteDesktopSendInput(
  sessionId: SessionId,
  event: RemoteDesktopInput
): Promise<void> {
  await invoke("remote_desktop_send_input", { sessionId, event });
}

/**
 * Release every key / mouse button held on the remote (#3402).
 *
 * The backend tracks what is held and synthesises the key-ups / button-up;
 * sent when the canvas or window loses focus. Ownership-gated in the backend.
 */
export async function remoteDesktopReleaseInput(sessionId: SessionId): Promise<void> {
  await invoke("remote_desktop_release_input", { sessionId });
}

/** Push local clipboard text to the remote. */
export async function remoteDesktopSendClipboard(
  sessionId: SessionId,
  text: string
): Promise<boolean> {
  // `false`: this window does not control the session, so nothing was sent (#6927).
  return (
    (await invoke<boolean | null>("remote_desktop_send_clipboard", { sessionId, text })) === true
  );
}

/** Read the remote clipboard text, if any. */
export async function remoteDesktopGetClipboard(sessionId: SessionId): Promise<string | null> {
  return await invoke<string | null>("remote_desktop_get_clipboard", { sessionId });
}

/**
 * Whether the session supports an image clipboard (RDP yes; VNC when
 * the server offers the Extended Clipboard `dib` format, #3472)
 * and the dimensions of the image the remote most recently copied, if any.
 * Ownership-gated in the backend: a non-owning window never sees the image.
 */
export async function remoteDesktopClipboardImageStatus(
  sessionId: SessionId
): Promise<ClipboardImageStatus> {
  return await invoke<ClipboardImageStatus>("remote_desktop_clipboard_image_info", {
    sessionId,
  });
}

/**
 * Copy the image the remote most recently copied onto the local OS clipboard.
 * Resolves to its dimensions, or null when there is no remote image.
 */
export async function remoteDesktopCopyClipboardImage(
  sessionId: SessionId
): Promise<ClipboardImageInfo | null> {
  return await invoke<ClipboardImageInfo | null>("remote_desktop_copy_clipboard_image", {
    sessionId,
  });
}

/**
 * Send the image on the local OS clipboard to the remote. Resolves to
 * its dimensions, or null when the local clipboard holds no image. Rejects when
 * the image exceeds the size caps or the session has no image clipboard (a VNC
 * server without Extended Clipboard `dib`).
 */
export async function remoteDesktopSendClipboardImage(
  sessionId: SessionId
): Promise<ClipboardImageInfo | null> {
  return await invoke<ClipboardImageInfo | null>("remote_desktop_send_clipboard_image", {
    sessionId,
  });
}

/**
 * List the files the remote most recently copied to its clipboard, surfaced for a
 * local paste with delayed rendering (#1804).
 *
 * Empty on any platform without an OS-clipboard delayed-render binding (the
 * sidecar keeps eagerly downloading files into the shared folder there), or when
 * the remote copied text / an image / nothing. The bytes are fetched only on the
 * actual paste — see {@link remoteDesktopBindClipboardFiles}.
 */
export async function remoteDesktopRemoteClipboardFiles(
  sessionId: SessionId
): Promise<RemoteClipboardFile[]> {
  return await invoke<RemoteClipboardFile[]>("remote_desktop_remote_clipboard_files", {
    sessionId,
  });
}

/**
 * Bind the remote-copied clipboard files onto the host OS clipboard so they can be
 * pasted into any local app (#1804). Returns the number of files bound.
 *
 * Installs a delayed-render promise: no bytes are fetched here — each file is
 * streamed from the remote only when the user actually pastes. Returns `0` when
 * the remote copied no pasteable files; rejects on a platform without a native
 * binding.
 */
export async function remoteDesktopBindClipboardFiles(sessionId: SessionId): Promise<number> {
  return await invoke<number>("remote_desktop_bind_clipboard_files", { sessionId });
}

/**
 * The certificate-trust prompt a session is waiting on, or `null` (#4004).
 *
 * The `remote-desktop-cert-prompt` event can fire before a freshly connected
 * tab subscribes to it, so the tab fetches any still-pending prompt once it
 * listens — otherwise the session would wait on a verdict nobody is asked for.
 */
export async function remoteDesktopPendingCertPrompt(
  sessionId: SessionId
): Promise<RemoteDesktopCertPromptPayload | null> {
  return (
    (await invoke<RemoteDesktopCertPromptPayload | null>("remote_desktop_pending_cert_prompt", {
      sessionId,
    })) ?? null
  );
}

/**
 * Deliver the user's verdict for an interactive certificate-trust prompt (#1767).
 *
 * `accept` proceeds with the untrusted server certificate; `remember` persists
 * its fingerprint so the host is trusted (not re-prompted) on future connects.
 */
export async function remoteDesktopCertDecision(
  sessionId: SessionId,
  accept: boolean,
  remember: boolean
): Promise<void> {
  await invoke("remote_desktop_cert_decision", { sessionId, accept, remember });
}

/**
 * Deliver the user's verdict for a pending SSH host-key prompt (#1959).
 *
 * `accept` proceeds with the connection; `remember` (only meaningful with
 * `accept`) persists the fingerprint so the host is trusted on future connects.
 * Returns whether a prompt with `promptId` was actually waiting (a stale reply
 * returns `false`).
 */
export async function sshHostKeyDecision(
  promptId: string,
  accept: boolean,
  remember: boolean
): Promise<boolean> {
  return await invoke<boolean>("ssh_host_key_decision", { promptId, accept, remember });
}

/**
 * Answer a pending SSH keyboard-interactive (OTP / 2FA) prompt (#3371).
 *
 * `responses` holds one answer per prompt, in order; `null` cancels the
 * authentication. Returns whether a prompt with `promptId` was actually waiting
 * (a stale reply returns `false`).
 */
export async function sshKeyboardInteractiveRespond(
  promptId: string,
  responses: string[] | null
): Promise<boolean> {
  return await invoke<boolean>("ssh_keyboard_interactive_respond", { promptId, responses });
}

/**
 * Resolve a graphical session's file-transfer side channel (#4191): SFTP on the
 * VNC SSH tunnel or the hosting agent's file service, the file host and the
 * default folder — or why there is none. Re-query after the session becomes
 * Active again (a reconnect builds a new tunnel).
 *
 * `linkedSecret` is the password or key passphrase the user just entered for
 * a linked SSH route that asked for it (`needsSecret`, #4265); the backend
 * keeps it in memory for the session.
 */
export async function remoteDesktopFileChannel(
  sessionId: SessionId,
  linkedSecret?: string
): Promise<RemoteDesktopFileChannel> {
  if (linkedSecret === undefined) {
    return await invoke<RemoteDesktopFileChannel>("remote_desktop_file_channel", { sessionId });
  }
  return await invoke<RemoteDesktopFileChannel>("remote_desktop_file_channel", {
    sessionId,
    linkedSecret,
  });
}

/**
 * Upload local files and folders to a graphical session's side channel
 * (#4192): one Transfers-queue upload per file, keyed by the graphical session
 * id, into `dest` (default: the session's default folder; a leading `~` is the
 * account's home). Name clashes keep both. Resolves as soon as the uploads are
 * queued; progress arrives as `transfer-progress` events.
 */
export async function remoteDesktopUpload(
  sessionId: SessionId,
  localPaths: string[],
  dest?: string
): Promise<RemoteDesktopUploadStarted> {
  return await invoke<RemoteDesktopUploadStarted>("remote_desktop_upload", {
    sessionId,
    localPaths,
    dest: dest ?? null,
  });
}

/**
 * Open the File Browser source of a graphical session's side channel (#4193):
 * the backend registers the route under `sessionId`, so the `session_*` file
 * commands (list, download, …) work on it. Refused unless the route is ready
 * (never view-only). Opens at `dir` (a leading `~` is the account's home; it
 * must exist) or the session's default folder.
 */
export async function remoteDesktopOpenFileBrowser(
  sessionId: SessionId,
  dir?: string
): Promise<RemoteDesktopFileBrowser> {
  return await invoke<RemoteDesktopFileBrowser>("remote_desktop_open_file_browser", {
    sessionId,
    dir: dir ?? null,
  });
}

/**
 * The File Browser source "Browse remote files" opened for a graphical
 * session, or `null` when none is open (#4384). The backend owns it — it
 * re-opens it after a reconnect and drops it when the session ends — so a tab
 * moved in from another window, or a reloaded window, reads it back here.
 */
export async function remoteDesktopFileBrowserSource(
  sessionId: SessionId
): Promise<RemoteDesktopFileBrowser | null> {
  return await invoke<RemoteDesktopFileBrowser | null>("remote_desktop_file_browser_source", {
    sessionId,
  });
}

/** Disconnect a graphical remote-desktop session. */
export async function remoteDesktopDisconnect(sessionId: SessionId): Promise<void> {
  await invoke("remote_desktop_disconnect", { sessionId });
}

/**
 * List remembered RDP hosts and their trusted certificate fingerprints (#1784).
 *
 * These are the hosts a user chose "Accept for host" for in the interactive
 * cert-trust prompt (#1767); the trust-management settings UI reviews them.
 */
export async function rdpTrustList(): Promise<RdpTrustedHost[]> {
  return await invoke<RdpTrustedHost[]>("rdp_trust_list");
}

/**
 * Forget a remembered RDP certificate (#1784). Pass a `fingerprint` to forget
 * just that one (the host is dropped once its last fingerprint is gone); omit it
 * to forget the whole host. Either way the next connect to that host re-prompts.
 * Returns whether anything was removed.
 */
export async function rdpTrustForget(host: string, fingerprint?: string): Promise<boolean> {
  return await invoke<boolean>("rdp_trust_forget", { host, fingerprint: fingerprint ?? null });
}

/**
 * Put forgotten RDP certificates back for `host`, with their subject and
 * original trusted-on date (#10126): the Undo of a forget on Settings ▸
 * Trusted hosts. Returns whether anything was added.
 */
export async function rdpTrustRestore(host: string, keys: RdpTrustedCert[]): Promise<boolean> {
  return await invoke<boolean>("rdp_trust_restore", { host, keys });
}

/**
 * List remembered SSH hosts and their trusted host-key fingerprints (#1968).
 *
 * These are the hosts a user chose "Accept for host" for in the interactive
 * host-key trust prompt (#1959); the trust-management settings UI reviews them.
 */
export async function sshTrustList(): Promise<SshTrustedHost[]> {
  return await invoke<SshTrustedHost[]>("ssh_trust_list");
}

/**
 * Forget a remembered SSH host key (#1968). Pass a `fingerprint` to forget just
 * that one (the host is dropped once its last fingerprint is gone); omit it to
 * forget the whole host. Either way the next connect to that host re-prompts.
 * Returns whether anything was removed.
 */
export async function sshTrustForget(host: string, fingerprint?: string): Promise<boolean> {
  return await invoke<boolean>("ssh_trust_forget", { host, fingerprint: fingerprint ?? null });
}

/**
 * Put forgotten SSH host keys back for `host`, with their key type and
 * original trusted-on date (#10126): the Undo of a forget on Settings ▸
 * Trusted hosts. Returns whether anything was added.
 */
export async function sshTrustRestore(host: string, keys: SshTrustedKey[]): Promise<boolean> {
  return await invoke<boolean>("ssh_trust_restore", { host, keys });
}

/**
 * What replacing the key of `host:port` in the user's `~/.ssh/known_hosts`
 * would change (#8252): the file, the recorded keys, any wildcard lines
 * termiHub leaves alone and any `@revoked` line that blocks the replace. Reads
 * only; shown in the confirmation before anything is written.
 */
export async function sshKnownHostsReplacePreview(
  host: string,
  port: number
): Promise<SshKnownHostsReplacePreview> {
  return await invoke<SshKnownHostsReplacePreview>("ssh_known_hosts_replace_preview", {
    host,
    port,
  });
}

/**
 * Replace the confirmed `fingerprints` recorded in the user's
 * `~/.ssh/known_hosts` for the host of the pending host-key prompt `promptId`
 * by the key that prompt asks about (#8252), after the user confirmed it. The
 * backend takes the key from the prompt, saves `known_hosts.old` first and
 * writes atomically; a `failed` outcome means the file is unchanged and
 * carries the reason.
 */
export async function sshKnownHostsReplace(
  promptId: string,
  fingerprints: string[]
): Promise<SshKnownHostsReplacement> {
  return await invoke<SshKnownHostsReplacement>("ssh_known_hosts_replace", {
    promptId,
    fingerprints,
  });
}

// --- Persistent session commands ---

/**
 * Start a persistent background session for a saved connection.
 * Returns the backend session ID. Idempotent: if the session is already
 * running the existing session ID is returned.
 */
export async function startPersistentSession(
  connectionId: string,
  typeId: string,
  settings: Record<string, unknown>,
  agentId?: string
): Promise<SessionId> {
  return await invoke<string>("start_persistent_session", {
    connectionId,
    typeId,
    settings,
    agentId,
  });
}

/**
 * Stop a persistent session, terminating the background process.
 * All attached tabs will receive a terminal-exit event.
 */
export async function stopPersistentSession(connectionId: string): Promise<void> {
  await invoke("stop_persistent_session", { connectionId });
}

/**
 * Adopt an already-running agent session into the desktop's persistent registry.
 *
 * Used when the sidebar's Active Sessions list surfaces a session the desktop
 * does not yet track (e.g. discovered after a tab close or app restart). After
 * adoption, `attachPersistentTab` can re-attach to it with scrollback replay.
 *
 * Returns the agent session ID (echoed back on success).
 */
export async function adoptPersistentSession(
  connectionId: string,
  agentId: string,
  agentSessionId: string
): Promise<SessionId> {
  return await invoke<string>("adopt_persistent_session", {
    connectionId,
    agentId,
    agentSessionId,
  });
}

/**
 * Register `tabId` as attached to the persistent session for `connectionId`.
 * Returns the new attached-tab count.
 */
export async function attachPersistentTab(connectionId: string, tabId: string): Promise<number> {
  return await invoke<number>("attach_persistent_tab", { connectionId, tabId });
}

/**
 * Unregister `tabId` from its persistent session, keeping the process alive.
 * Returns the new attached-tab count.
 */
export async function detachPersistentTab(sessionId: SessionId, tabId: string): Promise<number> {
  return await invoke<number>("detach_persistent_tab", { sessionId, tabId });
}

/**
 * Fetch the scrollback of an agent-hosted session: what this desktop received,
 * extended back with the agent daemon's own buffer.
 *
 * The backend ships the bytes as a compact base64 string over IPC (instead of a
 * JSON number-array — ~4–6x wire bloat plus a per-byte array allocation on a
 * buffer that can reach the 1 MiB ring-buffer ceiling); this wrapper decodes
 * them so callers still get raw bytes, byte-for-byte including high/non-UTF8
 * bytes.
 */
export async function getAgentSessionBuffer(sessionId: string): Promise<SessionScrollback> {
  return decodeScrollback(
    await invoke<ScrollbackReplay>("get_agent_session_buffer", { sessionId })
  );
}

/**
 * Whether the connect that opened `sessionId` resumed the tab's own agent
 * session after a user agent Disconnect, instead of starting a new one
 * (#5953). One-shot: the backend forgets the answer once asked.
 */
export async function takeResumedAgentSession(sessionId: string): Promise<boolean> {
  return await invoke<boolean>("take_resumed_agent_session", { sessionId });
}

/**
 * The agent's own session id of each agent-hosted session among the desktop
 * `sessionIds`, keyed by desktop session id (#5960). Direct and unknown
 * sessions are left out. For each of `tabIds` — tabs with no desktop session —
 * whose session a user agent Disconnect ended but the agent still runs, that
 * session's id is added, keyed by tab id (#7452).
 */
export async function agentSessionIds(
  sessionIds: string[],
  tabIds: string[] = []
): Promise<Record<string, string>> {
  return await invoke<Record<string, string>>("agent_session_ids", { sessionIds, tabIds });
}

/** List all active local sessions (includes remote proxy sessions). */
export async function listLocalSessions(): Promise<LocalSessionInfo[]> {
  return await invoke<LocalSessionInfo[]>("list_local_sessions");
}

/** List available serial ports */
export async function listSerialPorts(): Promise<string[]> {
  return await invoke<string[]>("list_serial_ports");
}

/** A detected serial port with the device behind it (#6932), generated via ts-rs. */
export type { SerialPortInfo };

/**
 * List the serial ports to offer, with the device behind each (#6932): one
 * `cu.*` entry per macOS device, no Bluetooth or debug consoles, and the
 * device's name, maker and USB ids where the OS reports them.
 */
export async function listSerialPortInfos(): Promise<SerialPortInfo[]> {
  return await invoke<SerialPortInfo[]>("list_serial_port_infos");
}

/** Result of {@link listAgentSerialPorts}, generated via ts-rs. */
export type { AgentSerialPortsResult };

/**
 * List the serial ports of a connected agent's host, freshly enumerated, for
 * the Port field of an agent-hosted serial connection (#5069). Resolves with
 * `supported: false` for an agent too old to list them on demand; rejects when
 * the agent is not connected or does not answer in time.
 */
export async function listAgentSerialPorts(agentId: string): Promise<AgentSerialPortsResult> {
  return await invoke<AgentSerialPortsResult>("list_agent_serial_ports", { agentId });
}

/** List available shells on this platform */
export async function listAvailableShells(): Promise<string[]> {
  return await invoke<string[]>("list_available_shells");
}

/**
 * The installed WSL distributions for the local shell pickers (#8845): listed,
 * none installed (always, off Windows), or unreadable with a reason (#8848).
 */
export async function listWslDistributions(): Promise<WslDistributionListing> {
  return await invoke<WslDistributionListing>("list_wsl_distributions");
}

/** Detect the user's default shell on this platform */
export async function getDefaultShell(): Promise<string | null> {
  return await invoke<string | null>("get_default_shell");
}

/** Why a custom shell path cannot be started (#7896). */
export type ShellPathProblem = "notFound" | "isDirectory" | "notExecutable";

/**
 * Check a custom shell path the way a local-shell connection's
 * `customShellPath` is checked when it connects (#7896): `null` when it can
 * be started, else why not.
 */
export async function checkCustomShellPath(path: string): Promise<ShellPathProblem | null> {
  return await invoke<ShellPathProblem | null>("check_custom_shell_path", { path });
}

/** Get the status of the shared X server that termiHub manages or has adopted. */
export async function xServerStatus(): Promise<XServerStatusReport> {
  return await invoke<XServerStatusReport>("x_server_status");
}

/** Stop the termiHub-managed X server. Rejects with an XServerError on failure. */
export async function xServerStop(): Promise<void> {
  return await invoke<void>("x_server_stop");
}

/**
 * Resolve or provision the shared X server (adopt an external one, or download
 * and launch the managed one). Emits `x-server-progress` events while running
 * and resolves with the final status. Rejects with a typed `XServerError` on
 * failure.
 */
export async function xServerEnsure(): Promise<XServerStatusReport> {
  return await invoke<XServerStatusReport>("x_server_ensure");
}

/**
 * Install the platform X server dependency (e.g. VcXsrv) when provisioning
 * reported it missing. Rejects with a typed `XServerError` carrying guidance
 * when the install cannot proceed automatically.
 */
export async function xServerInstallDependency(): Promise<void> {
  await invoke("x_server_install_dependency");
}

/**
 * Reply to a connect-time X server download-consent prompt (#1116), waking the
 * SSH connect paused on `id`. `decision` is `enable` (download/provision and
 * remember) or `notNow` (skip X forwarding this connect). Resolves `true` when a
 * paused connect matched the id, `false` when it was already resolved or unknown.
 */
export async function xServerConnectConsentReply(
  id: string,
  decision: XServerConsentDecision
): Promise<boolean> {
  return await invoke<boolean>("x_server_connect_consent_reply", { id, decision });
}

/** Validate an SSH key file path and return a user-facing hint. */
export async function validateSshKey(path: string): Promise<SshKeyValidation> {
  return await invoke<SshKeyValidation>("validate_ssh_key", { path });
}

/**
 * Whether an SSH private key file is passphrase-encrypted.
 *
 * Used to decide whether to prompt for a key passphrase at connect time based
 * on the key's actual encryption rather than the "Save password" flag (#885).
 * Rejects when the file cannot be read — callers should then prompt anyway so
 * an encrypted key never fails to connect silently.
 */
export async function isSshKeyEncrypted(path: string): Promise<boolean> {
  return await invoke<boolean>("is_ssh_key_encrypted", { path });
}

/** Defaults for "Generate new key…": a free path in ~/.ssh and `user@host` (#6967). */
export async function sshKeygenDefaults(): Promise<SshKeygenDefaults> {
  return await invoke<SshKeygenDefaults>("ssh_keygen_defaults");
}

/**
 * Generate an Ed25519 keypair (#6967). Rejects, writing nothing, when the
 * private key or its `.pub` file already exists.
 */
export async function generateSshKey(request: GenerateSshKeyRequest): Promise<GeneratedSshKey> {
  return await invoke<GeneratedSshKey>("generate_ssh_key", { request });
}

/**
 * The public key (`authorized_keys` line) for a private key path (#6967): its
 * `.pub` file, or derived when that is missing and the key is unencrypted.
 */
export async function readSshPublicKey(path: string): Promise<string> {
  return await invoke<string>("read_ssh_public_key", { path });
}

/** What {@link installSshPublicKey} is asked to do (#7076). */
export interface InstallSshPublicKeyRequest {
  /** The SSH form's settings: host, port, user, jump hosts, proxy. */
  settings: Record<string, unknown>;
  /** The private key whose public half is installed (never sent itself). */
  keyPath: string;
  /** The server password, used for this one connect and never saved. */
  password: string;
  /** Named in an unknown-host prompt the connect raises. */
  connectionName?: string;
  /** Makes the connect abortable with {@link cancelConnecting}. */
  connectId?: string;
}

/**
 * "Install on server…" (#7076), the in-app `ssh-copy-id`: connects once with
 * password auth and appends the key's public half to the server's
 * `~/.ssh/authorized_keys` (never twice). Rejects with the structured IPC
 * error on a connect or sign-in failure (`auth_failed` for a wrong password).
 */
export async function installSshPublicKey(
  request: InstallSshPublicKeyRequest
): Promise<SshKeyInstallOutcome> {
  const name = request.connectionName?.trim();
  return await invoke<SshKeyInstallOutcome>("ssh_install_public_key", {
    settings: request.settings,
    keyPath: request.keyPath,
    password: request.password,
    connectionName: name ? name : null,
    connectId: request.connectId ?? null,
  });
}

/** Check if Docker is available on the local system. */
export async function checkDockerAvailable(): Promise<boolean> {
  return await invoke<boolean>("check_docker_available");
}

/**
 * One container of the local runtime, as listed for the container picker.
 * Generated from the core `ContainerInfo` via ts-rs (#3088).
 */
export type { DockerContainerInfo };

/**
 * List the containers (running first) of the selected local container runtime
 * (`auto` / `docker` / `podman`). Rejects with the runtime's error message when
 * it is unreachable.
 */
export async function listDockerContainers(runtime?: string): Promise<DockerContainerInfo[]> {
  return await invoke<DockerContainerInfo[]>("list_docker_containers", {
    runtime: runtime ?? null,
  });
}

/** Result of {@link listAgentDockerContainers}, generated via ts-rs (#3088). */
export type { AgentDockerContainersResult };

/**
 * List the containers of a connected agent host's container runtime, for the
 * picker of an agent-hosted Docker connection (#3424). Resolves with
 * `supported: false` for an agent too old to list containers; rejects with the
 * agent's error when its runtime is unreachable.
 */
export async function listAgentDockerContainers(
  agentId: string,
  runtime?: string
): Promise<AgentDockerContainersResult> {
  return await invoke<AgentDockerContainersResult>("list_agent_docker_containers", {
    agentId,
    runtime: runtime ?? null,
  });
}

/** Check if Podman is available on the local system. */
export async function checkPodmanAvailable(): Promise<boolean> {
  return await invoke<boolean>("check_podman_available");
}

// --- Connection persistence commands ---

/** Load all saved connections and folders from disk */
export async function loadConnectionsAndFolders(): Promise<ConnectionData> {
  return await invoke<ConnectionData>("load_connections_and_folders");
}

/** Save (add or update) a connection, returning its persisted (recomputed) id. */
export async function saveConnection(connection: SavedConnection): Promise<string> {
  return await invoke<string>("save_connection", { connection });
}

/** What happened to a duplicated connection's stored secrets (#6841). */
export type DuplicateSecrets = "copied" | "none" | "notCopied";

/** The result of {@link duplicateConnectionInBackend}. */
export interface DuplicatedConnection {
  /** The id the copy was saved under (recomputed from folder + name). */
  id: string;
  /** Whether the original's stored secrets were copied to the copy. */
  secrets: DuplicateSecrets;
}

/**
 * Save `connection` as a duplicate of `originalId` (#6841). The backend puts
 * the copy right after the original when they share a folder and copies the
 * original's stored secrets inside the credential store, so no secret crosses
 * IPC.
 */
export async function duplicateConnectionInBackend(
  connection: SavedConnection,
  originalId: string,
  originalSource: string | null
): Promise<DuplicatedConnection> {
  return await invoke<DuplicatedConnection>("duplicate_connection", {
    connection,
    originalId,
    originalSource,
  });
}

/** Delete a connection by ID, optionally from an external file */
export async function deleteConnectionFromBackend(
  id: string,
  sourceFile?: string | null
): Promise<void> {
  await invoke("delete_connection", { id, sourceFile: sourceFile ?? null });
}

/** Move a connection between storage files */
export async function moveConnectionToFile(
  connectionId: string,
  currentSource: string | null,
  targetSource: string | null
): Promise<SavedConnection> {
  return await invoke<SavedConnection>("move_connection_to_file", {
    connectionId,
    currentSource,
    targetSource,
  });
}

/**
 * Save an edited connection whose storage file changed (#3590): the backend
 * writes the edit to `connection.sourceFile` and removes it from
 * `currentSource` in one step. Returns the connection as written to the target.
 */
export async function saveConnectionToFile(
  connection: SavedConnection,
  currentSource: string | null
): Promise<SavedConnection> {
  return await invoke<SavedConnection>("save_connection_to_file", {
    connection,
    currentSource,
  });
}

/** Save (add or update) a folder */
export async function saveFolder(folder: ConnectionFolder): Promise<void> {
  await invoke("save_folder", { folder });
}

/**
 * Move a folder under `parentId` (`null` = the top level) to `index` among its
 * new siblings (`null` = last) (#6839). Resolves with the folder's id after the
 * move (ids are paths, so a re-parent changes it); rejects with the reason a
 * move into itself, a subfolder or onto a sibling's name is refused.
 */
export async function moveFolderInBackend(
  folderId: string,
  parentId: string | null,
  index: number | null
): Promise<string> {
  return await invoke<string>("move_folder", { folderId, parentId, index });
}

/** Delete a folder by ID */
export async function deleteFolderFromBackend(id: string): Promise<void> {
  await invoke("delete_folder", { id });
}

// `ImportPreview` (import-file summary) and `ConnectionImportResult` (the
// completed-import counts plus the shared named credentials the import
// carried, #3564) are generated from their Rust source of
// truth via ts-rs and re-exported here so existing consumers keep importing them
// from `@/services/api`.
export type { ImportPreview, ConnectionImportResult };

/** Type guard: whether a caught rejection is a structured {@link ImportError}. */
export function isImportError(err: unknown): err is ImportError {
  if (typeof err !== "object" || err === null) return false;
  const kind = (err as { kind?: unknown }).kind;
  return kind === "wrongPassword" || kind === "other";
}

/** Preview the contents of an import file without performing the import. */
export async function previewImport(json: string): Promise<ImportPreview> {
  return await invoke<ImportPreview>("preview_import", { json });
}

/**
 * Export connections with optional encrypted credentials.
 *
 * With an `exportPassword` (credentials included) the backend re-authenticates
 * exactly like the credential-vault export: in master-password mode
 * `masterPassword` must verify against the store (#3598); in OS-keychain mode
 * the OS verifies the user and `masterPassword` is ignored.
 */
export async function exportConnectionsEncrypted(
  exportPassword: string | null,
  connectionIds: string[] | null,
  masterPassword: string | null = null
): Promise<string> {
  return await invoke<string>("export_connections_encrypted", {
    exportPassword,
    connectionIds,
    masterPassword,
  });
}

/** Import connections with optional credential decryption. */
export async function importConnectionsWithCredentials(
  json: string,
  importPassword: string | null
): Promise<ConnectionImportResult> {
  return await invoke<ConnectionImportResult>("import_connections_with_credentials", {
    json,
    importPassword,
  });
}

/** Drain and return any recovery warnings from app startup. */
export async function getRecoveryWarnings(): Promise<RecoveryWarning[]> {
  return await invoke<RecoveryWarning[]>("get_recovery_warnings");
}

// --- Settings commands ---

/** Get the current application settings */
export async function getSettings(): Promise<AppSettings> {
  return await invoke<AppSettings>("get_settings");
}

/** Update and persist application settings */
export async function saveSettings(settings: AppSettings): Promise<void> {
  await invoke("save_settings", { settings });
}

/**
 * Change the durable log file's verbosity live, without a restart.
 *
 * `level` is one of `off`/`error`/`warn`/`info`/`debug`/`trace`. Persistence is
 * separate — the caller also writes `fileLogLevel` into the settings document so
 * the level survives a restart.
 */
export async function setFileLogLevel(
  level: NonNullable<AppSettings["fileLogLevel"]>
): Promise<void> {
  await invoke("set_file_log_level", { level });
}

/** Absolute path of the current application log file, or `null` if unresolved. */
export async function getLogFilePath(): Promise<string | null> {
  return await invoke<string | null>("get_log_file_path");
}

/** The pending crash-report notice, or `null` when nothing crashed since last acknowledged. */
export async function getCrashReportNotice(): Promise<CrashReportNotice | null> {
  return await invoke<CrashReportNotice | null>("get_crash_report_notice");
}

/** Mark every current crash report as seen so the next-start notice does not repeat. */
export async function acknowledgeCrashReports(): Promise<void> {
  await invoke("acknowledge_crash_reports");
}

/** Read one (already redacted) crash report's text by file name. */
export async function readCrashReport(name: string): Promise<string> {
  return await invoke<string>("read_crash_report", { name });
}

/**
 * Run free text through the diagnostics redactor (#7017): secrets, host names,
 * IP addresses, usernames and home paths are masked, exactly as in the export.
 */
export async function redactDiagnosticText(text: string): Promise<string> {
  return await invoke<string>("redact_diagnostic_text", { text });
}

/** List the files a diagnostics export would contain, before anything is written. */
export async function previewDiagnosticsBundle(): Promise<DiagnosticsBundleEntry[]> {
  return await invoke<DiagnosticsBundleEntry[]>("preview_diagnostics_bundle");
}

/**
 * The redacted text one diagnostics bundle entry will hold, by its name in the
 * zip (#7020): the same redaction the export writes, so the preview is exactly
 * what the zip contains.
 */
export async function previewDiagnosticsEntry(name: string): Promise<string> {
  return await invoke<string>("preview_diagnostics_entry", { name });
}

/** Every local crash report, newest first, including ones already seen (#7020). */
export async function listCrashReports(): Promise<LocalCrashReport[]> {
  return await invoke<LocalCrashReport[]>("list_crash_reports");
}

/**
 * List the crash reports of every already-connected remote agent (#3574). Never
 * connects to an agent; an agent too old to share them has `supported: false`.
 */
export async function listAgentCrashReports(): Promise<AgentCrashReports[]> {
  return await invoke<AgentCrashReports[]>("list_agent_crash_reports");
}

/**
 * List the log files of every already-connected remote agent (#4519). Never
 * connects to an agent; an agent too old to share them has `supported: false`.
 */
export async function listAgentLogs(): Promise<AgentLogs[]> {
  return await invoke<AgentLogs[]>("list_agent_logs");
}

/** Pending "agent crashed since last connect" notices (#3593). */
export async function getAgentCrashNotices(): Promise<AgentCrashNotice[]> {
  return await invoke<AgentCrashNotice[]>("get_agent_crash_notices");
}

/** Mark an agent's crash report (and every older one) as seen so its notice does not repeat. */
export async function acknowledgeAgentCrashNotice(agentId: string, name: string): Promise<void> {
  await invoke("acknowledge_agent_crash_notice", { agentId, name });
}

/**
 * Read one crash report of an already-connected agent over the existing
 * connection (#3593) — capped and redacted again on this computer.
 */
export async function readAgentCrashReport(agentId: string, name: string): Promise<string> {
  return await invoke<string>("read_agent_crash_report", { agentId, name });
}

/**
 * Write the redacted diagnostics zip to a user-chosen absolute `.zip` path,
 * adding the selected remote agent crash reports (#3574) and log files (#4519).
 */
export async function exportDiagnosticsBundle(
  destination: string,
  agentReports: AgentCrashReportRef[] = [],
  agentLogs: AgentLogRef[] = []
): Promise<DiagnosticsExportResult> {
  return await invoke<DiagnosticsExportResult>("export_diagnostics_bundle", {
    destination,
    agentReports,
    agentLogs,
  });
}

/**
 * Get the current shell-integration registration + staleness status
 * (registered state, whether the recorded exe path matches the current
 * executable, portable-mode flag, and detected file managers).
 */
export async function getShellIntegrationStatus(): Promise<ShellIntegrationStatus> {
  return await invoke<ShellIntegrationStatus>("get_shell_integration_status");
}

/**
 * Persist the shell-integration settings and, when the integration is currently
 * registered, refresh the OS context-menu registration so it reflects the edited
 * entries. Returns the recomputed registration + staleness status.
 */
export async function saveShellIntegrationSettings(
  shellIntegration: ShellIntegrationSettings
): Promise<ShellIntegrationStatus> {
  return await invoke<ShellIntegrationStatus>("save_shell_integration_settings", {
    shellIntegration,
  });
}

/**
 * Persist the Session Picker's "Remember this choice" (#1561): save the picked
 * target onto the entry that triggered the spawn, so a later context-menu click
 * opens it directly instead of prompting again. Re-registers the OS context menu
 * when the integration is registered, since the remembered kind is part of the
 * command line the surface invokes. An unknown `entryId` is a no-op.
 */
export async function rememberSpawnChoice(
  entryId: string,
  target: SpawnTarget
): Promise<ShellIntegrationStatus> {
  return await invoke<ShellIntegrationStatus>("remember_spawn_choice", {
    entryId,
    target,
  });
}

/**
 * Register the configured entries as OS file-manager context-menu items and
 * persist the updated registration status. Returns the refreshed status.
 */
export async function installShellIntegration(): Promise<ShellIntegrationStatus> {
  return await invoke<ShellIntegrationStatus>("install_shell_integration");
}

/**
 * Remove all OS file-manager context-menu registrations and persist the updated
 * registration status. Returns the refreshed status.
 */
export async function uninstallShellIntegration(): Promise<ShellIntegrationStatus> {
  return await invoke<ShellIntegrationStatus>("uninstall_shell_integration");
}

/** Reload external connection files */
export async function reloadExternalConnections(): Promise<SavedConnection[]> {
  return await invoke<SavedConnection[]>("reload_external_connections");
}

// --- SFTP transfer types ---
//
// The standalone UUID `sftp_*` session commands (open/close/list/stat/realpath/
// read/write/mkdir/delete/rename/download/upload/…) were retired in #2314. SSH
// file browsing, editing, and transfers now go through the `session_*` /
// `ConnectionType` path (see the session-scoped mirrors below and
// `sessionListDir` / `sessionDownload` / …). Only the transfer event/queue types
// remain here; they are protocol-agnostic (SFTP and FTP). Cancelling a transfer
// goes through the generic queue controls below (`transferCancel`).

// The transfer event/queue DTOs are generated via ts-rs (#3088)
// from the projection mirrors in `app/src-tauri/src/transfers_projection/store.rs`,
// which deserialize exactly what core's `transfer-progress` payloads emit. The
// #1336 rich `transfer-progress` fields stay optional.
export type { TransferQueueState, TransferProgress };

/**
 * Rejection raised by {@link runTrackedTransfer} when a transfer settles via a
 * terminal `transfer-progress` event (`cancelled` / `error`), as opposed to an
 * early/synchronous failure that never reached the background transfer.
 *
 * The terminal success/error toast is owned exclusively by the
 * `transfer-progress` event path (`useTransferEvents`, #1286) so a single
 * transfer yields exactly one toast. Callers such as `runTransfer` use this
 * marker to recognise "the event path already surfaced this outcome" and skip
 * their own terminal toast (they just dismiss their pending toast), while still
 * surfacing early failures that produced no transfer event.
 */
export class TransferTerminalError extends Error {
  /** `"cancelled"` when the user aborted; `"error"` on a real failure. */
  readonly phase: "cancelled" | "error";

  constructor(phase: "cancelled" | "error", message: string) {
    super(message);
    this.name = "TransferTerminalError";
    this.phase = phase;
  }
}

/**
 * Start a background transfer and await its terminal `transfer-progress` event.
 *
 * The backend runs transfers in the background on a dedicated channel and
 * returns a `transferId` synchronously (#1245). This bridges that
 * fire-and-return command to the await-completion callers: it resolves with the
 * bytes transferred on `done`, and rejects with a {@link TransferTerminalError}
 * on `cancelled` / `error`. `onRegistered` sees the `transferId` the instant the
 * start command returns, ahead of any progress event (#1632).
 *
 * The listener is attached BEFORE `start` runs: a tiny file on a fast backend
 * (an agent's ranged slices) settles before the command returns, and a listener
 * attached afterwards would miss its `done` and hang the caller forever — the
 * stalled folder paste of #4922.
 */
async function runTrackedTransfer(
  start: () => Promise<string>,
  onRegistered?: (transferId: string) => void
): Promise<number> {
  const watch = await watchTransferSettlements();
  try {
    const transferId = await start();
    onRegistered?.(transferId);
    return await watch.settled(transferId);
  } finally {
    watch.stop();
  }
}

// --- Generic transfer-queue controls (#1336) ---

/**
 * Pause an in-flight transfer.
 *
 * Resolves `true` when the transfer accepted the pause (a live queued SFTP or
 * FTP transfer) and `false` on a no-op — an unknown or already-finished id.
 * Callers must not report success on `false`.
 */
export async function transferPause(transferId: string): Promise<boolean> {
  return await invoke<boolean>("transfer_pause", { transferId });
}

/** Resume a paused transfer. Resolves `true` on a real state change, `false` on
 * a no-op (see {@link transferPause}). */
export async function transferResume(transferId: string): Promise<boolean> {
  return await invoke<boolean>("transfer_resume", { transferId });
}

/** Cancel a transfer (queued, active, or paused). Resolves `true` when a
 * transfer was cancelled, `false` for an unknown/already-finished id. Works for
 * every queued transfer, including a paused row rehydrated from a previous run;
 * a file of a local folder copy cancels the rest of its folder (#3613). */
export async function transferCancel(transferId: string): Promise<boolean> {
  return await invoke<boolean>("transfer_cancel", { transferId });
}

/** Manually retry a failed transfer. Resolves `true` on a real state change,
 * `false` on a no-op (see {@link transferPause}). */
export async function transferRetry(transferId: string): Promise<boolean> {
  return await invoke<boolean>("transfer_retry", { transferId });
}

// --- Folder-paste manifests (#3630) ---

/**
 * Record a folder paste that is about to be copied file by file and resolve
 * its manifest id (#3630). End it with {@link folderPasteEnd} once every file
 * landed; one still recorded at the next launch is reported by
 * {@link folderPasteTakeInterrupted}.
 */
export async function folderPasteBegin(
  operation: FolderPasteOperation,
  source: FolderPasteEndpoint,
  destination: FolderPasteEndpoint
): Promise<string> {
  return await invoke<string>("folder_paste_begin", { operation, source, destination });
}

/** Remove a folder-paste manifest (the folder landed, or its notice was handled). */
export async function folderPasteEnd(pasteId: string): Promise<void> {
  await invoke("folder_paste_end", { pasteId });
}

/**
 * Link a registered session transfer to the folder paste it copies a file for
 * (#3643), so a restart mid-paste reports that file through the paste's notice
 * rather than as an orphan paused Transfer Queue row.
 */
export async function folderPasteLinkTransfer(pasteId: string, transferId: string): Promise<void> {
  await invoke("folder_paste_link_transfer", { pasteId, transferId });
}

/**
 * Take the folder pastes a previous run left unfinished (#3630). Each is
 * returned once, so only one window shows its notice.
 */
export async function folderPasteTakeInterrupted(): Promise<InterruptedFolderPaste[]> {
  return await invoke<InterruptedFolderPaste[]>("folder_paste_take_interrupted");
}

// --- Local filesystem commands ---

/** Return the current user's home directory path. */
export async function getHomeDir(): Promise<string> {
  return await invoke<string>("get_home_dir");
}

/**
 * An entry as the frontend addresses it (#7842): one the backend sent its
 * raw bytes for (`rawPath`, a path that is not valid UTF-8, #7824) has its
 * raw address as `path`, so every action, the clipboard, the editor and
 * navigation reach that entry and never one named by its lossy text. Shown
 * paths decode it again (`toDisplayPath`, `displayAddress`).
 */
export function addressedEntry(entry: FileEntry): FileEntry {
  return entry.rawPath ? { ...entry, path: rawAddress(entry.rawPath) } : entry;
}

/** {@link addressedEntry} of every entry of a listing. */
function addressedEntries(entries: FileEntry[]): FileEntry[] {
  return entries.some((e) => e.rawPath) ? entries.map(addressedEntry) : entries;
}

/** List directory contents on the local filesystem. */
export async function localListDir(path: string): Promise<FileEntry[]> {
  return addressedEntries(await invoke<FileEntry[]>("local_list_dir", { path }));
}

/**
 * Create a private (`0700`) staging directory for a remote drag-out (#3457) and
 * return the local target path for each entry, in order. Folders (and every
 * file's parent) are created up front (#3491). Each segment is sanitized by the
 * backend so a hostile remote name can never escape the directory.
 */
export async function dragOutCreateStaging(
  entries: DragOutStagingEntry[]
): Promise<DragOutStagingDir> {
  return await invoke<DragOutStagingDir>("drag_out_create_staging", { entries });
}

/**
 * Stage dragged rows of a byte-based session (Docker / remote agent) for a
 * drag-out (#3491): the backend reads them through the session — recursing into
 * folders within bounds — and writes them into a staging directory it owns.
 * Returns the directory and the local path of each dragged row, in order.
 */
export async function dragOutStageSession(
  sessionId: string,
  entries: DragOutSessionEntry[]
): Promise<DragOutStagingDir> {
  return await invoke<DragOutStagingDir>("drag_out_stage_session", { sessionId, entries });
}

/** Delete a staging directory created by {@link dragOutCreateStaging}. */
export async function dragOutDiscardStaging(dir: string): Promise<void> {
  await invoke("drag_out_discard_staging", { dir });
}

/**
 * Start a native OS file drag of existing local `paths` out of this window and
 * resolve with how it ended (#3457).
 */
export async function dragOutStart(paths: string[]): Promise<DragOutResult> {
  return await invoke<DragOutResult>("drag_out_start", { paths });
}

/**
 * The reserved session id queued local copies run under (Rust
 * `LOCAL_TRANSFER_SESSION` #3567): they have no live session, so
 * their Transfer Queue rows are keyed on this instead.
 */
export const LOCAL_TRANSFER_SESSION = "local";

/**
 * Copy a file or directory on the local filesystem, through the transfer queue
 * when it is big enough to be worth tracking (#3567, folders #3605).
 *
 * A file above the backend's direct-copy threshold (8 MiB) registers a queued
 * transfer — progress, pause/resume, cancel, retry — whose id and source path
 * are handed to `onRegistered` (to seed its Transfer Queue row) before this
 * resolves on completion. A smaller file is copied directly. A folder is laid
 * out directly (dirs, symlinks, small files — merging into an existing
 * destination folder) and each of its large files queued as its own row;
 * cancelling one cancels the folder's rest. Special files the folder walk
 * skipped are handed to `onSkipped`. Local ↔ WSL copies go through here too:
 * WSL paths are host `//wsl$` UNC paths.
 *
 * `overwrite` is `true` only once the user confirmed replacing what is at
 * `destPath` (#7743); otherwise an existing destination — also a name spelled
 * in another case on a case-insensitive disk — is refused as already existing
 * and left as it is.
 *
 * Resolves to whether any of the copy was tracked by the queue (whose event
 * path then owns the terminal toasts) once every queued file settled; rejects
 * with a {@link TransferTerminalError} when a tracked file was cancelled or
 * failed.
 */
export async function localCopyStart(
  srcPath: string,
  destPath: string,
  overwrite: boolean,
  onRegistered?: (transferId: string, srcPath: string) => void,
  onSkipped?: (skipped: string[]) => void
): Promise<boolean> {
  // Listen *before* starting: a local copy just over the threshold can settle
  // before a listener registered after the command returns would attach.
  const watch = await watchTransferSettlements();
  try {
    const started = await invoke<LocalCopyStarted | null>("local_copy_start", {
      srcPath,
      destPath,
      overwrite,
    });
    const skipped = started?.skipped ?? [];
    if (skipped.length > 0) onSkipped?.(skipped);
    const queued = started?.queued ?? [];
    if (queued.length === 0) return false;
    for (const copy of queued) onRegistered?.(copy.transferId, copy.srcPath);
    const outcomes = await Promise.allSettled(queued.map((copy) => watch.settled(copy.transferId)));
    const failed = outcomes.find((o): o is PromiseRejectedResult => o.status === "rejected");
    if (failed) throw failed.reason;
    return true;
  } finally {
    watch.stop();
  }
}

/** A running watch over terminal `transfer-progress` events. */
interface TransferSettlementWatch {
  /**
   * Resolve with the bytes transferred once `transferId` is `done` (even if it
   * settled before this was called); reject with a {@link TransferTerminalError}
   * on `cancelled` / `error`.
   */
  settled: (transferId: string) => Promise<number>;
  /** Stop listening. */
  stop: () => void;
}

/**
 * Start recording terminal `transfer-progress` events so a transfer's
 * settlement is never missed, however fast it runs — the race
 * a listener attached after the start command returns is exposed to when a
 * transfer finishes first (#4922).
 */
async function watchTransferSettlements(): Promise<TransferSettlementWatch> {
  const { listen } = await import("@tauri-apps/api/event");
  const seen = new Map<string, TransferProgress>();
  const waiters = new Map<string, (p: TransferProgress) => void>();
  const unlisten = await listen<TransferProgress>("transfer-progress", (event) => {
    const p = event.payload;
    if (p.phase === "transferring") return;
    const waiter = waiters.get(p.transferId);
    if (waiter) waiter(p);
    else seen.set(p.transferId, p);
  });
  const settle = (p: TransferProgress): number => {
    if (p.phase === "done") return p.transferred;
    if (p.phase === "cancelled") throw new TransferTerminalError("cancelled", "Transfer cancelled");
    throw new TransferTerminalError("error", p.message ?? "Transfer failed");
  };
  return {
    settled: (transferId) =>
      new Promise<number>((resolve, reject) => {
        const finish = (p: TransferProgress) => {
          waiters.delete(transferId);
          try {
            resolve(settle(p));
          } catch (err) {
            reject(err);
          }
        };
        const early = seen.get(transferId);
        if (early) finish(early);
        else waiters.set(transferId, finish);
      }),
    stop: unlisten,
  };
}

/** Create a directory on the local filesystem. */
export async function localMkdir(path: string): Promise<void> {
  await invoke("local_mkdir", { path });
}

/** Delete a file or directory on the local filesystem. */
export async function localDelete(path: string, isDirectory: boolean): Promise<void> {
  await invoke("local_delete", { path, isDirectory });
}

/**
 * Move a file or directory on the local filesystem to the OS Trash / Recycle
 * Bin (#8802). Fails with a `not_supported` code when the Trash can't take it
 * there (a network mount, a volume without a Trash). The receipt says whether
 * an Undo can put it back (#8812).
 */
export async function localMoveToTrash(path: string): Promise<TrashReceipt> {
  return await invoke<TrashReceipt>("local_move_to_trash", { path });
}

/**
 * Put an item moved to the Trash back where it was (#8812). Fails with
 * `already_exists` when something took its old path, `not_found` when it left
 * the Trash.
 */
export async function localRestoreFromTrash(receipt: TrashReceipt): Promise<void> {
  await invoke("local_restore_from_trash", { receipt });
}

/** Open the OS Trash / Recycle Bin in the file manager (#8812). */
export async function localShowTrash(): Promise<void> {
  await invoke("local_show_trash");
}

/**
 * Rename a file or directory on the local filesystem.
 *
 * Replaces an existing `newPath` unless `options.overwrite` is `false`; then
 * the backend refuses atomically (where the OS supports it) with an "already
 * exists" error instead of clobbering (#5157).
 */
export async function localRename(
  oldPath: string,
  newPath: string,
  options?: { overwrite?: boolean }
): Promise<void> {
  await invoke("local_rename", { oldPath, newPath, overwrite: options?.overwrite });
}

/**
 * Change the permission bits (chmod) of a local file or directory.
 *
 * `mode` is the low 12 bits of a Unix mode (e.g. `0o755`). Unix hosts only —
 * on other platforms the backend returns a "not supported" error.
 */
export async function localSetPermissions(path: string, mode: number): Promise<void> {
  await invoke("local_set_permissions", { path, mode });
}

/**
 * Change the owner and/or group of a local file or directory.
 *
 * Each side is a numeric id, a user or group name this computer resolves
 * (#8318), or `null` to leave it unchanged. Unix hosts only — other platforms
 * return a "not supported" error; an unknown name is refused before anything
 * changes.
 */
export async function localSetOwner(
  path: string,
  user: number | string | null,
  group: number | string | null
): Promise<void> {
  await invoke("local_set_owner", {
    path,
    uid: typeof user === "number" ? user : null,
    gid: typeof group === "number" ? group : null,
    user: typeof user === "string" ? user : null,
    group: typeof group === "string" ? group : null,
  });
}

/**
 * Create a symbolic link at `linkPath` pointing at `target` on the local
 * filesystem. Unix hosts only — other platforms return a "not supported" error.
 */
export async function localCreateSymlink(target: string, linkPath: string): Promise<void> {
  await invoke("local_create_symlink", { target, linkPath });
}

/** Read a local file's contents as a UTF-8 string. */
export async function localReadFile(path: string): Promise<string> {
  return await invoke<string>("local_read_file", { path });
}

/**
 * Read a local file's raw bytes (#8661). The editor reads bytes on every
 * transport and decides itself whether they are text (`utils/fileTextProbe`),
 * so a binary file or another encoding never fails as a raw decode error. The
 * backend ships them base64-encoded, as {@link sessionReadFile} does.
 */
export async function localReadFileBytes(path: string): Promise<Uint8Array> {
  return base64ToBytes(await invoke<string>("local_read_file_bytes", { path }));
}

/**
 * Get metadata (including size) for a single local file.
 *
 * Backs the editor's large-file guard: the frontend
 * stats before reading so it can warn instead of freezing on a huge file.
 * Mirrors {@link sessionStat} so local and remote share one guard path.
 */
export async function localStat(path: string): Promise<FileEntry> {
  return addressedEntry(await invoke<FileEntry>("local_stat", { path }));
}

/**
 * The machine's logical drives (`C:`, `D:`, mapped network drives) for the
 * local file browser's drive menu (#7185). Empty outside Windows.
 */
export async function localListDrives(): Promise<LocalDrive[]> {
  return await invoke<LocalDrive[]>("local_list_drives");
}

/**
 * Write a string to a local file.
 *
 * With `options.exclusive` the file must not exist yet: it is created
 * atomically and an existing file is left untouched with an "already exists"
 * error (the file browser's New File, #5157).
 */
export async function localWriteFile(
  path: string,
  content: string,
  options?: { exclusive?: boolean }
): Promise<void> {
  await invoke("local_write_file", { path, content, exclusive: options?.exclusive });
}

/**
 * Open a local folder in the OS file manager (Finder / Explorer / …).
 *
 * The backend accepts only an existing absolute directory and reveals a
 * launching bundle (e.g. `Foo.app`) in its parent instead of opening it, so this
 * can never start a program (#3115).
 */
export async function localOpenFolder(path: string): Promise<void> {
  await invoke("local_open_folder", { path });
}

/**
 * Start watching a local file for external on-disk changes (#1620).
 *
 * `watchId` is an opaque per-editor-instance key; the resulting
 * `local-file-changed` events carry it back so the right editor reloads.
 * Re-watching the same id replaces the previous watch.
 */
export async function watchLocalFile(watchId: string, path: string): Promise<void> {
  await invoke("watch_local_file", { watchId, path });
}

/** Stop watching a local file previously registered with {@link watchLocalFile}. */
export async function unwatchLocalFile(watchId: string): Promise<void> {
  await invoke("unwatch_local_file", { watchId });
}

/**
 * Start watching a local directory for external on-disk changes (#1626).
 *
 * `watchId` is an opaque per-browser-instance key; the resulting
 * `local-dir-changed` events carry it back so the right file browser refreshes.
 * Re-watching the same id replaces the previous watch (used to re-target when
 * the browsed directory changes).
 */
export async function watchLocalDir(watchId: string, path: string): Promise<void> {
  await invoke("watch_local_dir", { watchId, path });
}

/** Stop watching a local directory previously registered with {@link watchLocalDir}. */
export async function unwatchLocalDir(watchId: string): Promise<void> {
  await invoke("unwatch_local_dir", { watchId });
}

// --- Session-based file browsing commands ---
// These work with any connection type that has file browser capability
// (including remote agent sessions) by using the terminal session ID directly.

/** Whether `err` refuses a folder with more entries than one listing carries. */
function isListingTooLarge(err: unknown): boolean {
  return parseBackendError(err).code === "too_large";
}

/**
 * One page of a folder listing via a session's file browser capability
 * (#7747). `cursor` is the previous page's `nextCursor`; omit it for the
 * first page.
 */
export async function sessionListFilesPage(
  sessionId: string,
  path: string,
  cursor: string | null = null
): Promise<FileListPage> {
  const page = await invoke<FileListPage>("session_list_files_page", { sessionId, path, cursor });
  return { ...page, entries: addressedEntries(page.entries) };
}

/**
 * Told the number of entries in each part of a listing as it arrives (#7807),
 * so a caller can bound and report a walk before the whole folder is held.
 * Throwing from it stops the listing.
 */
export type ListingPageHook = (entries: number) => void;

/**
 * Every entry of a folder, following each page's cursor to the last
 * (#7747). Refuses a cursor that does not move on, so a peer that repeats a
 * page cannot loop the walk forever. `onPage` is told each page's size before
 * the next is asked for, so a bound it enforces stops a peer that pages on
 * without end (#7807).
 */
export async function sessionListAllPages(
  sessionId: string,
  path: string,
  onPage?: ListingPageHook
): Promise<FileEntry[]> {
  let entries: FileEntry[] = [];
  let cursor: string | null = null;
  const seen = new Set<string>();
  for (;;) {
    const page: FileListPage = await sessionListFilesPage(sessionId, path, cursor);
    onPage?.(page.entries.length);
    // concat, not push(...): a spread of 50,000 arguments can overflow the stack.
    entries = entries.concat(page.entries);
    cursor = page.nextCursor;
    if (cursor === null) return entries;
    if (seen.has(cursor)) throw new Error(`The listing of ${path} repeated a page.`);
    seen.add(cursor);
  }
}

/**
 * List a folder's contents via a session's file browser capability: every
 * entry, for a copy or a lookup that must see the whole folder. A folder over
 * the 50,000 entries one listing carries is listed page by page (#7747).
 * `onPage` is told the size of each part as it arrives (#7807).
 */
export async function sessionListFiles(
  sessionId: string,
  path: string,
  onPage?: ListingPageHook
): Promise<FileEntry[]> {
  let entries: FileEntry[];
  try {
    entries = addressedEntries(
      await invoke<FileEntry[]>("session_list_files", { sessionId, path })
    );
  } catch (err) {
    if (!isListingTooLarge(err)) throw err;
    return await sessionListAllPages(sessionId, path, onPage);
  }
  onPage?.(entries.length);
  return entries;
}

/**
 * The first page of a folder for the file browser to show (#7747): the
 * whole folder when one listing carries it, otherwise its first page with the
 * cursor of the next, so the browser can offer to load more.
 */
export async function sessionListFirstPage(sessionId: string, path: string): Promise<FileListPage> {
  try {
    const entries = await invoke<FileEntry[]>("session_list_files", { sessionId, path });
    return { entries: addressedEntries(entries), nextCursor: null };
  } catch (err) {
    if (!isListingTooLarge(err)) throw err;
    return await sessionListFilesPage(sessionId, path);
  }
}

/**
 * Read a file via a session's file browser capability. Returns raw bytes.
 *
 * The backend ships the bytes as a compact base64 string over IPC (instead of a
 * JSON number-array — ~4x wire bloat plus a per-byte array allocation) and this
 * wrapper decodes them, so callers still get raw bytes.
 */
export async function sessionReadFile(sessionId: string, path: string): Promise<Uint8Array> {
  const b64 = await invoke<string>("session_read_file", { sessionId, path });
  return base64ToBytes(b64);
}

/**
 * Get metadata for a single file via a session's file browser capability.
 *
 * Backs the editor's remote external-change detection (#1627): the frontend
 * re-stats the open file on an interval and compares `modified`/`size`.
 */
export async function sessionStat(sessionId: string, path: string): Promise<FileEntry> {
  return addressedEntry(await invoke<FileEntry>("session_stat", { sessionId, path }));
}

/**
 * Write raw bytes to a file via a session's file browser capability.
 *
 * The bytes are base64-encoded before crossing IPC (instead of a JSON
 * number-array — ~4x wire bloat plus a per-byte array allocation); the backend
 * decodes them back to raw bytes before the write.
 *
 * `overwrite` is `true` when the write may replace an existing file (an
 * editor saving the file it opened, a Replace the user confirmed, #7743);
 * otherwise an existing `path` is refused as already existing and kept.
 */
export async function sessionWriteFile(
  sessionId: string,
  path: string,
  data: Uint8Array | number[],
  overwrite: boolean
): Promise<void> {
  await invoke("session_write_file", { sessionId, path, data: bytesToBase64(data), overwrite });
}

/**
 * Copy a local file to a session (the byte-based upload leg). The backend reads
 * the local file, so the bytes never cross IPC (#3115).
 *
 * `overwrite` is `true` only once the user confirmed replacing an existing
 * file (#7734); otherwise an existing `remotePath` is refused as already
 * existing and left as it is.
 */
export async function sessionUploadLocalFile(
  sessionId: string,
  localPath: string,
  remotePath: string,
  overwrite: boolean
): Promise<void> {
  await invoke("session_upload_local_file", { sessionId, localPath, remotePath, overwrite });
}

/**
 * Copy a session file to the local disk (the byte-based download leg). The
 * backend writes the local file (#3115). `overwrite` as for
 * {@link sessionUploadLocalFile}, for `localPath` (#7734).
 */
export async function sessionDownloadToLocalFile(
  sessionId: string,
  remotePath: string,
  localPath: string,
  overwrite: boolean
): Promise<void> {
  await invoke("session_download_to_local_file", { sessionId, remotePath, localPath, overwrite });
}

/** Delete a file or directory via a session's file browser capability. */
export async function sessionDeleteFile(sessionId: string, path: string): Promise<void> {
  await invoke("session_delete_file", { sessionId, path });
}

/** Rename a file or directory via a session's file browser capability. */
export async function sessionRenameFile(
  sessionId: string,
  oldPath: string,
  newPath: string
): Promise<void> {
  await invoke("session_rename_file", { sessionId, oldPath, newPath });
}

/** Create a directory via a session's file browser capability. */
export async function sessionMkdir(sessionId: string, path: string): Promise<void> {
  await invoke("session_mkdir", { sessionId, path });
}

/**
 * Change the permission bits (chmod) of a file via a session's file browser
 * capability.
 *
 * `mode` is the low 12 bits of a Unix mode (e.g. `0o755`). Only SFTP-backed
 * (SSH) and local sessions support this; byte-based backends (FTP, Docker)
 * reject it with a "not supported" error.
 */
export async function sessionSetPermissions(
  sessionId: string,
  path: string,
  mode: number
): Promise<void> {
  await invoke("session_set_permissions", { sessionId, path, mode });
}

/**
 * Change the owner (`uid`) and/or group (`gid`) of a file via a session's file
 * browser capability.
 *
 * A `null`/omitted id leaves that side unchanged. Only SFTP-backed (SSH) sessions
 * support this; byte-based backends (FTP, Docker) reject it with a "not
 * supported" error.
 */
export async function sessionSetOwner(
  sessionId: string,
  path: string,
  uid: number | null,
  gid: number | null
): Promise<void> {
  await invoke("session_set_owner", { sessionId, path, uid, gid });
}

/**
 * Create a symbolic link at `linkPath` pointing at `target` via a session's file
 * browser capability.
 *
 * Only SFTP-backed (SSH) sessions support this; byte-based backends (FTP,
 * Docker) reject it with a "not supported" error.
 */
export async function sessionCreateSymlink(
  sessionId: string,
  target: string,
  linkPath: string
): Promise<void> {
  await invoke("session_create_symlink", { sessionId, target, linkPath });
}

/**
 * Refuse a paste of a file onto itself, or of a folder into its own subtree,
 * before anything is written (#5330). The backend resolves both paths (SFTP
 * `realpath`, the container's `readlink -f`, the agent's or FTP server's
 * real path, else a `.`/`..` normalisation), so a symlink alias or a
 * respelled path is caught where a textual check is not. `sessionId` is the
 * destination; a paste from another session passes it as `srcSessionId`
 * (#5355), and is refused only when both sessions reach one filesystem (one
 * agent host, one server as one user, one container). Rejects with
 * `copy <src> to <dest> refused: …`; resolves when the paste may go ahead.
 */
export async function sessionCheckPaste(
  sessionId: string,
  src: string,
  dest: string,
  srcSessionId?: string
): Promise<void> {
  await invoke("session_check_paste", {
    sessionId,
    src,
    dest,
    srcSessionId: srcSessionId ?? null,
  });
}

/**
 * Copy `src` → `dest` within a session's backend (same-backend copy) via its
 * file browser capability.
 *
 * Only SFTP-backed (SSH) and local sessions support this; byte-based backends
 * (FTP, Docker) reject it with a "not supported" error. Cross-backend /
 * remote↔remote copy is handled by {@link sessionCopyRemote}, not this call.
 */
export async function sessionCopy(sessionId: string, src: string, dest: string): Promise<void> {
  await invoke("session_copy", { sessionId, src, dest });
}

// --- Session-scoped SFTP advanced operations & transfers (#2312, #2313) ---
//
// Session-path mirrors of the standalone `sftp_*` advanced ops, routed through
// the session's `ConnectionType` file browser rather than a separate
// `SftpManager` UUID session. They only succeed for an SFTP-backed (SSH)
// session; other backends return a "does not support SFTP advanced operations"
// error. Part of the #2307 convergence: they let SSH file browsing / editing
// resolve its core `SftpFileBrowser` from the session id, retiring the frontend
// `sftpSessionId` model (#2313) without removing the backend `SftpManager`
// registry (that is #2314).

/**
 * Resolve a remote path to its canonical absolute form via a session's SFTP
 * realpath. Mirror of the retired standalone `sftp_realpath` command (#2312, #2314).
 *
 * Pass `"."` to resolve the session's home directory instead of guessing
 * `/home/<user>`.
 */
export async function sessionRealpath(sessionId: string, path: string): Promise<string> {
  return await invoke<string>("session_realpath", { sessionId, path });
}

/**
 * Probe whether the connecting user can write a specific remote file, via a
 * non-destructive SFTP write-open probe on a session (#2312); the probe never
 * modifies the file.
 */
export async function sessionCheckWritable(
  sessionId: string,
  remotePath: string
): Promise<Writability> {
  return await invoke<Writability>("session_check_writable", { sessionId, remotePath });
}

/**
 * Write a string to a remote file with `sudo`-elevated privileges over a
 * session's SFTP connection (#2312): returns a typed
 * {@link ElevatedWriteResult} rather than throwing on an authorization failure,
 * so the caller can re-prompt on `incorrectPassword`. The temp file is always
 * cleaned up and the password is never logged on the backend.
 */
export async function sessionWriteFileElevated(
  sessionId: string,
  remotePath: string,
  content: string,
  sudoPassword: string
): Promise<ElevatedWriteResult> {
  return await invoke<ElevatedWriteResult>("session_write_file_elevated", {
    sessionId,
    remotePath,
    content,
    sudoPassword,
  });
}

/**
 * Report whether a session's SFTP connection can open an exec channel (i.e. run
 * remote commands such as `sudo`) (#2312): `true` for a normal SSH+shell
 * connection, `false` for an SFTP-only / relayed connection.
 */
export async function sessionHasExecCapability(sessionId: string): Promise<boolean> {
  return await invoke<boolean>("session_has_exec_capability", { sessionId });
}

/**
 * Report which attribute operations — chmod, chown and symlink creation — a
 * session's file browser performs (#4353). Resolved per session: all three for
 * SSH (SFTP), a Unix local filesystem and an agent-hosted SSH or local session;
 * none for Docker, FTP or WSL.
 */
export async function sessionFileCapabilities(sessionId: string): Promise<FileAttributeOps> {
  return await invoke<FileAttributeOps>("session_file_capabilities", { sessionId });
}

/**
 * Report whether a session can drive the rich transfer-queue model — i.e.
 * whether {@link sessionDownload} / {@link sessionUpload} register a tracked,
 * pausable/resumable transfer for it rather than a blocking byte-based fallback.
 *
 * `true` for an SFTP-backed (SSH) or FTP-backed session, `false` for a byte-based
 * backend (Docker / remote-agent) or an unknown session. The backend resolves the
 * transfer executor from the live session, so FTP credentials are never sent to
 * the frontend.
 */
export async function sessionSupportsTransferQueue(sessionId: string): Promise<boolean> {
  return await invoke<boolean>("session_supports_transfer_queue", { sessionId });
}

/**
 * Report whether a session's files take a name that is not valid UTF-8 by its
 * bytes (#7853): `true` for an agent-hosted local session (the agent host's
 * own filesystem) and an SSH session's SFTP (#7825), `false` for FTP, Docker,
 * WSL and an unknown session.
 * An upload keeps such a name only onto a session that does; otherwise it is
 * skipped and reported.
 */
export async function sessionKeepsRawNames(sessionId: string): Promise<boolean> {
  return await invoke<boolean>("session_keeps_raw_names", { sessionId });
}

/**
 * Report whether a session can be either end of a streamed session-to-session
 * copy ({@link sessionCopyRemote}): `true` for an SFTP- or Docker-backed
 * session and for an agent-hosted session whose agent serves ranged slices
 * (#4115), `false` for FTP, agents without `fileRanges` or unknown sessions,
 * which keep the byte-based read/write fallback (#3586).
 */
export async function sessionSupportsRemoteCopy(sessionId: string): Promise<boolean> {
  return await invoke<boolean>("session_supports_remote_copy", { sessionId });
}

/**
 * Download a remote file to a local path over a session's SFTP connection.
 *
 * Registers a background (#2312, mirroring the retired standalone `sftp_download`):
 * transfer on a **dedicated** channel and resolves with the bytes transferred
 * once it completes (#1245), so listing / navigating the same session stays live
 * during the transfer. `onRegistered` fires once with the backend `transferId`
 * the instant the start command returns, for seeding the Transfer Queue ahead of
 * any progress event (#1632).
 *
 * `overwrite` is `true` only once the user confirmed replacing an existing
 * file (#7734). Otherwise an existing `localPath` is refused as already
 * existing, and the transfer — retried or relaunched — never replaces a file
 * that appeared meanwhile.
 */
export async function sessionDownload(
  sessionId: string,
  remotePath: string,
  localPath: string,
  overwrite: boolean,
  onRegistered?: (transferId: string) => void
): Promise<number> {
  return await runTrackedTransfer(
    () =>
      invoke<string>("session_download", {
        sessionId,
        remotePath,
        localPath,
        overwrite,
      }),
    onRegistered
  );
}

/**
 * Upload a local file to a remote path over a session's SFTP connection.
 *
 * Registers a background (#2312, mirroring the retired standalone `sftp_upload`):
 * transfer on a dedicated channel and resolves with the bytes transferred once
 * it completes (#1245). See {@link sessionDownload} for `overwrite` (for
 * `remotePath`) and `onRegistered`.
 */
export async function sessionUpload(
  sessionId: string,
  localPath: string,
  remotePath: string,
  overwrite: boolean,
  onRegistered?: (transferId: string) => void
): Promise<number> {
  return await runTrackedTransfer(
    () =>
      invoke<string>("session_upload", {
        sessionId,
        localPath,
        remotePath,
        overwrite,
      }),
    onRegistered
  );
}

/**
 * How an upload over the existing `remotePath` of a session would write it
 * (#9214), asked without changing anything: `inPlace` when it can only write
 * the file itself, so a stopped upload leaves it incomplete; `unknown` when
 * the backend cannot tell. The conflict question asks before "Upload and
 * replace".
 */
export async function sessionUploadReplacePreview(
  sessionId: string,
  remotePath: string
): Promise<ReplacePreview> {
  return await invoke<ReplacePreview>("session_upload_replace_preview", {
    sessionId,
    remotePath,
  });
}

/**
 * Stream a file from one session to another as ONE tracked transfer, with no
 * local staging file (Docker ends since #3586).
 *
 * Registers ONE background transfer on the rich queue model — reading the source
 * session (a dedicated SFTP channel, a streaming `docker exec`, or an agent's
 * 256 KiB ranged slices, #4115) and writing the destination session the same way — and resolves with the bytes
 * transferred once it completes. Replaces the whole-file read/write round trip
 * for every pair of streamable sessions; pause/resume/retry and byte-verified
 * offset resume all work as for {@link sessionDownload}/{@link sessionUpload}.
 * `onRegistered` fires once with the backend `transferId` the instant the start
 * command returns, for seeding the Transfer Queue ahead of any progress event
 * (#1632). Both endpoints must pass {@link sessionSupportsRemoteCopy}.
 *
 * `overwrite` is `true` only once the user confirmed replacing an existing
 * file (#7743). Otherwise an existing `dstPath` is refused as already
 * existing, and the copy — retried or relaunched — never replaces a file that
 * appeared meanwhile.
 */
export async function sessionCopyRemote(
  srcSession: string,
  srcPath: string,
  dstSession: string,
  dstPath: string,
  overwrite: boolean,
  onRegistered?: (transferId: string) => void
): Promise<number> {
  return await runTrackedTransfer(
    () =>
      invoke<string>("session_copy_remote", {
        srcSession,
        srcPath,
        dstSession,
        dstPath,
        overwrite,
      }),
    onRegistered
  );
}

/**
 * Open a remote file in VS Code over a session's SFTP connection: download, open
 * with `--wait`, re-upload on close (#2383). The standalone `vscode_open_remote`
 * command it once mirrored was retired in #2314.
 */
export async function sessionVscodeOpenRemote(
  sessionId: string,
  remotePath: string
): Promise<void> {
  await invoke("session_vscode_open_remote", { sessionId, remotePath });
}

// --- VS Code integration ---

/** Check if VS Code CLI (`code`) is available on PATH. */
export async function vscodeAvailable(): Promise<boolean> {
  return await invoke<boolean>("vscode_available");
}

/** Open a local file in VS Code (fire-and-forget). */
export async function vscodeOpenLocal(path: string): Promise<void> {
  await invoke("vscode_open_local", { path });
}

/**
 * Upload a VS Code copy kept after a failed or conflicting upload again
 * (#7726). Without `overwrite` the server's file is checked first, as on the
 * first upload; with it, the server's change is overwritten. Resolves with the
 * new outcome, which may keep the copy again.
 */
export async function vscodeEditUpload(
  editId: string,
  overwrite: boolean
): Promise<VscodeEditCompleteEvent> {
  return await invoke<VscodeEditCompleteEvent>("vscode_edit_upload", { editId, overwrite });
}

// --- Agent commands ---

/** Connect to a remote agent via SSH. Returns capabilities. */
export async function connectAgent(
  agentId: string,
  config: RemoteAgentConfig,
  agentSettings?: AgentSettings
): Promise<AgentConnectResult> {
  return await invoke<AgentConnectResult>("connect_agent", {
    agentId,
    config,
    agentSettings: agentSettings ?? null,
  });
}

/** Push updated AgentSettings to a running agent and persist locally. */
export async function applyAgentSettings(agentId: string, settings: AgentSettings): Promise<void> {
  await invoke("apply_agent_settings", { agentId, settings });
}

/**
 * Request a deferred agent update. Omit `binaryPath` to apply the agent's
 * already-staged pending update (the banner case). When the agent is idle it
 * applies immediately (`applied: true`); otherwise it defers until the last of
 * `activeSessions` sessions disconnects (`applied: false`).
 */
export async function requestAgentDeferredUpdate(
  agentId: string,
  binaryPath?: string,
  version?: string
): Promise<AgentDeferredUpdateResult> {
  return await invoke<AgentDeferredUpdateResult>("request_agent_deferred_update", {
    agentId,
    binaryPath,
    version,
  });
}

/**
 * Cancel the wait for a deferred agent update (#7126): the agent keeps the
 * staged update but no longer applies it when its last session closes.
 * Resolves to `false` when nothing was waiting (it already ran). An agent
 * older than protocol 0.54.0 rejects with an unsupported-agent error.
 */
export async function cancelAgentDeferredUpdate(agentId: string): Promise<boolean> {
  return await invoke<boolean>("cancel_agent_deferred_update", { agentId });
}

/**
 * Request a coordinated agent update (#1602 / #1351). The agent broadcasts
 * an `agent.update_pending` notice to every *other* connected host, gives them a
 * window to disconnect cleanly, then applies through the deferred-apply path —
 * never interrupting active sessions. Omit `binaryPath` to apply the agent's
 * already-staged pending update (the coordinated "Apply Now" path).
 */
export async function requestAgentUpdate(
  agentId: string,
  binaryPath?: string,
  version?: string
): Promise<AgentCoordinatedUpdateResult> {
  return await invoke<AgentCoordinatedUpdateResult>("request_agent_update", {
    agentId,
    binaryPath,
    version,
  });
}

/**
 * Stop the backend's reconnect after a coordinated agent update (#4489). By
 * default this is the user's Cancel, which every window reports with a manual
 * Reconnect. `{ superseded: true }` marks a newer action that owns the agent
 * (deleting it): the notice simply goes away. Resolves to whether a reconnect
 * was running.
 */
export async function cancelAgentUpdateReconnect(
  agentId: string,
  options?: { superseded?: boolean }
): Promise<boolean> {
  if (options?.superseded) {
    return await invoke<boolean>("cancel_agent_update_reconnect", { agentId, superseded: true });
  }
  return await invoke<boolean>("cancel_agent_update_reconnect", { agentId });
}

/**
 * Disconnect from a remote agent. By default this is a user Disconnect, which
 * the backend reports to every window as such so all of them end the agent's
 * hosted tabs (#4447). `{ endHostedSessions: false }` marks a suspend that is
 * followed by a reconnect (agent update, Force reconnect): the tabs stay
 * resumable.
 */
export async function disconnectAgent(
  agentId: string,
  options?: { endHostedSessions?: boolean }
): Promise<void> {
  if (options?.endHostedSessions === false) {
    await invoke("disconnect_agent", { agentId, endHostedSessions: false });
  } else {
    await invoke("disconnect_agent", { agentId });
  }
}

/**
 * Sweep every agent whose backend I/O task has already died (`alive=false`).
 *
 * Manual resource-hygiene escape hatch for the Open Connections panel. Returns
 * the ids that were pruned.
 */
export async function pruneDeadAgents(): Promise<string[]> {
  return await invoke<string[]>("prune_dead_agents");
}

/**
 * Cancel an in-flight (still connecting) agent connect. Aborts the blocking
 * SSH + initialize handshake promptly instead of waiting out the connect
 * timeout; the backend then emits `disconnected` (single writer). No-op if the
 * connect already finished. Returns whether a connecting agent was found
 * (#1235).
 */
export async function cancelConnectAgent(agentId: string): Promise<boolean> {
  return await invoke<boolean>("cancel_connect_agent", { agentId });
}

/** Gracefully shut down a remote agent and disconnect. Returns detached session count. */
export async function shutdownAgent(agentId: string, reason?: string): Promise<number> {
  return await invoke<number>("shutdown_agent", { agentId, reason: reason ?? null });
}

/** List active sessions on an agent. */
export async function listAgentSessions(agentId: string): Promise<AgentSessionInfo[]> {
  return await invoke<AgentSessionInfo[]>("list_agent_sessions", { agentId });
}

/**
 * List every session running on an agent's host — including ones another
 * desktop holds and orphans nobody holds — with who controls each (#3369).
 */
export async function listAgentHostSessions(agentId: string): Promise<AgentHostSessionsResult> {
  return await invoke<AgentHostSessionsResult>("list_agent_host_sessions", { agentId });
}

/**
 * Explicitly take over an agent session another desktop holds (#3369):
 * the other desktop is evicted ("Taken over by another desktop" + Reclaim).
 * Only call this from a confirmed user action; then open a tab bound to it.
 */
export async function takeOverAgentSession(agentId: string, sessionId: string): Promise<void> {
  await invoke("take_over_agent_session", { agentId, sessionId });
}

/** Close a specific session on a remote agent (frees serial port, SSH channel, etc.). */
export async function closeAgentSession(agentId: string, sessionId: string): Promise<void> {
  await invoke("close_agent_session", { agentId, sessionId });
}

/** Save a session definition on an agent. */
export async function saveAgentDefinition(
  agentId: string,
  definition: ConnectionCreateParams
): Promise<AgentDefinitionInfo> {
  return await invoke<AgentDefinitionInfo>("save_agent_definition", { agentId, definition });
}

/** Delete a session definition on an agent. */
export async function deleteAgentDefinition(agentId: string, definitionId: string): Promise<void> {
  await invoke("delete_agent_definition", { agentId, definitionId });
}

/** List saved connections and folders on an agent. */
export async function listAgentConnections(agentId: string): Promise<AgentConnectionsData> {
  return await invoke<AgentConnectionsData>("list_agent_connections", { agentId });
}

/** Update a saved connection definition on an agent. */
export async function updateAgentDefinition(
  agentId: string,
  params: ConnectionUpdateParams
): Promise<AgentDefinitionInfo> {
  return await invoke<AgentDefinitionInfo>("update_agent_definition", { agentId, params });
}

/** Create a folder on an agent. */
export async function createAgentFolder(
  agentId: string,
  name: string,
  parentId?: string | null
): Promise<AgentFolderInfo> {
  return await invoke<AgentFolderInfo>("create_agent_folder", {
    agentId,
    name,
    parentId: parentId ?? null,
  });
}

/** Update a folder on an agent. */
export async function updateAgentFolder(
  agentId: string,
  params: FolderUpdateParams
): Promise<AgentFolderInfo> {
  return await invoke<AgentFolderInfo>("update_agent_folder", { agentId, params });
}

/** Delete a folder on an agent. */
export async function deleteAgentFolder(agentId: string, folderId: string): Promise<void> {
  await invoke("delete_agent_folder", { agentId, folderId });
}

// --- Agent setup commands ---

/**
 * Detect the remote host's architecture before opening the setup dialog.
 * Establishes a temporary SSH connection and runs `uname -m` / `uname -s`.
 */
export async function detectAgentArch(config: RemoteAgentConfig): Promise<RemoteArchInfo> {
  return await invoke<RemoteArchInfo>("detect_agent_arch", { config });
}

/**
 * Check a local agent file before setup (#7776): `verified` when a `.sig`
 * sidecar next to it verifies with a termiHub key, `unverified` without one,
 * `rejected` (with a reason) when it is unreadable or its signature fails.
 */
export async function checkLocalAgentBinary(path: string): Promise<LocalAgentBinaryCheck> {
  return await invoke<LocalAgentBinaryCheck>("check_local_agent_binary", { path });
}

/** Upload and install the remote agent binary on a host. */
export async function setupRemoteAgent(
  agentId: string,
  config: RemoteAgentConfig,
  setupConfig: AgentSetupConfig
): Promise<AgentSetupResult> {
  return await invoke<AgentSetupResult>("setup_remote_agent", {
    agentId,
    config,
    setupConfig,
  });
}

/**
 * Cancel an in-flight agent deploy/setup, aborting the background SFTP upload /
 * script injection between steps and rolling back the partial upload (#1242).
 * No-op if no run is in flight. Returns whether a run was found.
 */
export async function cancelAgentSetup(agentId: string): Promise<boolean> {
  return await invoke<boolean>("cancel_agent_setup", { agentId });
}

// --- Agent deployment commands ---

/**
 * Update the agent: shut down the running instance, then deploy a new binary.
 *
 * Runs the connected-host guard first: if other hosts are connected, resolves
 * to `{ kind: "otherHostsConnected", hosts }` without touching the remote, so
 * the caller can warn the user and retry via {@link updateAgentForce}.
 */
export async function updateAgent(
  agentId: string,
  config: RemoteAgentConfig,
  deployConfig: AgentDeployConfig
): Promise<AgentDeployResult> {
  return await invoke<AgentDeployResult>("update_agent", { agentId, config, deployConfig });
}

/**
 * Force an agent update, bypassing the connected-host guard. Call after the
 * user confirms in the Update dialog that other hosts are connected (#1349).
 * Those hosts are not cut off: their workers keep running and move to the new
 * version when they reconnect (#4037).
 */
export async function updateAgentForce(
  agentId: string,
  config: RemoteAgentConfig,
  deployConfig: AgentDeployConfig
): Promise<AgentDeployResult> {
  return await invoke<AgentDeployResult>("update_agent_force", { agentId, config, deployConfig });
}

/**
 * List the hosts connected to the agent other than this desktop (#4038). The
 * backend sends `agent.list_connections` and drops this desktop's own
 * `client_id`. Read-only; feeds the Update dialog's connected-host warning.
 */
export async function listAgentHosts(agentId: string): Promise<ConnectedHost[]> {
  return await invoke<ConnectedHost[]>("list_agent_hosts", { agentId });
}

// --- Agent persistence commands ---

/** Save (add or update) a remote agent definition to disk. */
export async function saveRemoteAgent(agent: SavedRemoteAgent): Promise<void> {
  await invoke("save_remote_agent", { agent });
}

/** Delete a remote agent definition from disk. */
export async function deleteRemoteAgentFromBackend(id: string): Promise<void> {
  await invoke("delete_remote_agent", { id });
}

/** Reorder remote agents by providing agent IDs in the desired order. */
export async function reorderRemoteAgents(agentIds: string[]): Promise<void> {
  await invoke("reorder_remote_agents", { agentIds });
}

/**
 * Store the user's order of the Favorites group (#7977): its row keys
 * (`saved:<id>`, `agent:<agentId>:<definitionId>`) in the order shown.
 */
export async function reorderFavorites(keys: string[]): Promise<void> {
  await invoke("reorder_favorites", { keys });
}

/** Reorder saved connections by providing connection IDs in the desired order. */
export async function reorderConnections(connectionIds: string[]): Promise<void> {
  await invoke("reorder_connections", { connectionIds });
}

// --- Session-based monitoring commands ---

/**
 * Whether a program in the session now reads a line with its echo off, a
 * password or a code (#6014): read from a local shell's PTY on Unix. `null`
 * where the backend cannot tell (remote sessions, Windows).
 */
export async function sessionInputHidden(sessionId: string): Promise<boolean | null> {
  return await invoke<boolean | null>("session_input_hidden", { sessionId });
}

/**
 * What runs in the foreground of a local shell's terminal (#6804): the shell
 * itself at its prompt (`isShell`) or the program it runs, by name. `null`
 * where the backend cannot tell (remote sessions, Windows).
 */
export async function sessionForegroundProgram(
  sessionId: string
): Promise<ForegroundProgram | null> {
  return await invoke<ForegroundProgram | null>("session_foreground_program", { sessionId });
}

/** Return the capabilities of an active session. */
export async function sessionGetCapabilities(
  sessionId: string
): Promise<{ monitoring: boolean; fileBrowser: boolean; processes: boolean }> {
  return await invoke<{ monitoring: boolean; fileBrowser: boolean; processes: boolean }>(
    "session_get_capabilities",
    {
      sessionId,
    }
  );
}

/**
 * The cipher, MAC, key exchange and host-key algorithm the session's SSH
 * transport negotiated (#5896), asked when the status bar's security popover
 * opens. `null` for a non-SSH session, an unknown one, and an agent-hosted
 * one on an agent that predates it — the popover then says "Encrypted (SSH)".
 */
export async function getSshAlgorithms(sessionId: string): Promise<SshNegotiatedAlgorithms | null> {
  return await invoke<SshNegotiatedAlgorithms | null>("get_ssh_algorithms", { sessionId });
}

/**
 * The starting directory a local shell could not use and where it started
 * instead (#6757), for the strip above the terminal. `null` when the shell
 * started where it was asked to, for other session types, and for an
 * agent-hosted shell on an agent that predates it.
 */
export async function getDirectoryFallback(sessionId: string): Promise<DirectoryFallback | null> {
  return await invoke<DirectoryFallback | null>("get_directory_fallback", { sessionId });
}

/**
 * Whether ModemManager may take the first bytes of a serial session's port
 * right after it opened (#7497), direct or on an agent. `null` when nothing
 * may probe the port, for other session types, and for an agent older than
 * protocol 0.62.0.
 */
export async function getSerialAdvisory(sessionId: string): Promise<SerialPortAdvisory | null> {
  return await invoke<SerialPortAdvisory | null>("get_serial_advisory", { sessionId });
}

/**
 * What became of SSH agent forwarding for a direct SSH session (#6966):
 * `requested`, `noLocalAgent` (skipped: no SSH agent runs on this computer) or
 * `requestFailed`. `null` when forwarding is off, for an unknown session and
 * for other session types.
 */
export async function getSshAgentForwarding(sessionId: string): Promise<SshAgentForwarding | null> {
  return await invoke<SshAgentForwarding | null>("get_ssh_agent_forwarding", { sessionId });
}

/**
 * The DTR / RTS levels of a serial session (#6753), direct or on an agent
 * (#6761); `null` for any other session and for an agent that cannot tell
 * (an older one), which hides the serial rows of the terminal menus.
 */
export async function getSerialLineState(sessionId: string): Promise<SerialLineState | null> {
  return await invoke<SerialLineState | null>("get_serial_line_state", { sessionId });
}

/**
 * Send a BREAK, set DTR / RTS, or pulse DTR on a serial session (#6753),
 * direct or on an agent (#6761). Resolves with the line levels once the line
 * is restored.
 */
export async function serialLineControl(
  sessionId: string,
  action: SerialLineAction
): Promise<SerialLineState> {
  return await invoke<SerialLineState>("serial_line_control", { sessionId, action });
}

/**
 * Send a telnet command on a telnet session: a break (`IAC BRK`, #9546), which
 * a console server passes on to its serial port as a BREAK, or an Are You
 * There (`IAC AYT`, #9570), which a live server answers with visible text.
 */
export async function sendTelnetCommand(sessionId: string, command: TelnetCommand): Promise<void> {
  await invoke("send_telnet_command", { sessionId, command });
}

/**
 * List the top processes on the session's host, ranked by `query.sortBy` (CPU
 * or memory) after its optional name / user / pid filter (#9208).
 *
 * The host ranks before it caps, so a memory query shows the memory hogs. The
 * listing says which key ranked it, the cap, and whether the host applied the
 * query (an older agent sends its CPU top-N instead).
 *
 * Runs on whichever host owns the session (local machine, SSH/Docker/WSL target,
 * or — for an agent-hosted session — the agent). Rejects with a typed error when
 * the backend has no process capability.
 */
export async function listProcesses(
  sessionId: string,
  query: ProcessListQuery = { sortBy: "cpu" }
): Promise<ProcessListing> {
  return await invoke<ProcessListing>("list_processes", { sessionId, query });
}

/**
 * Terminate a process on the session's host.
 *
 * Targets the exact `pid` with `signal` (one of the named {@link KillSignal}s,
 * #3209). Rejects with a typed, human-readable error on failure (no such
 * process, permission denied, unsupported backend, or a signal the host cannot
 * deliver — e.g. anything but TERM/KILL for a Windows local process) — never
 * silently.
 */
export async function killProcess(
  sessionId: string,
  pid: number,
  signal: KillSignal
): Promise<void> {
  await invoke("kill_process", { sessionId, pid, signal });
}

/**
 * Start session-based monitoring; stats arrive via the system-monitor projection region.
 *
 * The backend owns monitor entry creation (#2224): `host` is the UI-only label the
 * client threads through so the server can create the `connecting` entry in the
 * authoritative `SystemMonitorStore`. `intervalMs` sets the collection cadence;
 * when omitted the backend default is used (#1233).
 *
 * `runLocation` chooses the execution host for the monitor (#2593): omitted or
 * `This computer` subscribes the session's own provider (unchanged behaviour); an
 * agent choice routes the subscription through that agent's own host so the
 * streamed samples come from the agent.
 */
export async function sessionMonitoringOpen(
  sessionId: string,
  host?: string | null,
  intervalMs?: number,
  runLocation?: RunLocation
): Promise<void> {
  await invoke("session_monitoring_open", { sessionId, host, intervalMs, runLocation });
}

/** Stop session-based monitoring. */
export async function sessionMonitoringClose(sessionId: string): Promise<void> {
  await invoke("session_monitoring_close", { sessionId });
}

/** Pause or resume a session monitor's collection loop (#1233). */
export async function sessionMonitoringSetPaused(
  sessionId: string,
  paused: boolean
): Promise<void> {
  await invoke("session_monitoring_set_paused", { sessionId, paused });
}

/** Change a session monitor's refresh interval in milliseconds (#1233). */
export async function sessionMonitoringSetInterval(
  sessionId: string,
  intervalMs: number
): Promise<void> {
  await invoke("session_monitoring_set_interval", { sessionId, intervalMs });
}

/** Cancel a session monitor's in-flight connect / collect (#1233). */
export async function sessionMonitoringCancel(sessionId: string): Promise<void> {
  await invoke("session_monitoring_cancel", { sessionId });
}

// --- Log commands ---

/** Retrieve the most recent log entries from the backend ring buffer. */
export async function getLogs(count: number): Promise<LogEntry[]> {
  return await invoke<LogEntry[]>("get_logs", { count });
}

/** Clear all buffered log entries in the backend. */
export async function clearLogs(): Promise<void> {
  await invoke("clear_logs");
}

// --- Credential store commands ---

/** Get the current credential store status. */
export async function getCredentialStoreStatus(): Promise<CredentialStoreStatusInfo> {
  return await invoke<CredentialStoreStatusInfo>("get_credential_store_status");
}

/**
 * Count the credentials recorded in the current store, without reading any
 * secret (#5837). Rejects while a master-password store is locked. An OS
 * Keychain count comes from termiHub's key index and can miss older items.
 */
export async function countSavedCredentials(): Promise<number> {
  return await invoke<number>("count_saved_credentials");
}

/**
 * Count every saved credential, including OS Keychain items saved before
 * termiHub's key index existed (#6820). Unlike {@link countSavedCredentials}
 * it probes the keychain (and so can show an OS access prompt), so call it
 * only once the user has asked to delete. Rejects while a master-password
 * store is locked.
 */
export async function countAllSavedCredentials(): Promise<number> {
  return await invoke<number>("count_all_saved_credentials");
}

/**
 * Delete every saved password and passphrase in the current credential store
 * (#6814), keeping the store itself (its mode and any master password).
 * Resolves to how many were deleted. Rejects while a master-password store is
 * locked. On the OS Keychain it also deletes items saved before termiHub's key
 * index existed (#6820).
 */
export async function deleteAllSavedCredentials(): Promise<number> {
  return await invoke<number>("delete_all_saved_credentials");
}

/** Unlock the master password credential store. */
export async function unlockCredentialStore(password: string): Promise<void> {
  await invoke("unlock_credential_store", { password });
}

/**
 * Reset a master password credential store so it can be set up again (#1144).
 * The old file is kept as a timestamped backup next to it (#7669); its path is
 * returned.
 */
export async function resetCredentialStore(): Promise<ResetCredentialStoreResult> {
  return invoke<ResetCredentialStoreResult>("reset_credential_store");
}

/** Lock the master password credential store. */
export async function lockCredentialStore(): Promise<void> {
  await invoke("lock_credential_store");
}

/**
 * Change the master password for the credential store. Rejects with a
 * {@link ChangeMasterPasswordError}: `wrongMasterPassword` for a wrong current
 * password (#9017).
 */
export async function changeMasterPassword(
  currentPassword: string,
  newPassword: string
): Promise<void> {
  await invoke("change_master_password", { currentPassword, newPassword });
}

/** Type guard: whether a rejection is a {@link ChangeMasterPasswordError}. */
export function isChangeMasterPasswordError(err: unknown): err is ChangeMasterPasswordError {
  if (typeof err !== "object" || err === null) return false;
  const kind = (err as { kind?: unknown }).kind;
  return kind === "wrongMasterPassword" || kind === "other";
}

/**
 * Whether a rejection says the master password was wrong (#9017): the typed
 * `wrongMasterPassword` kind of change, biometric setup and export errors, or
 * the unlock error's `wrongMasterPassword` flag. Never reads the message.
 */
export function isWrongMasterPasswordError(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const e = err as { kind?: unknown; wrongMasterPassword?: unknown };
  return e.kind === "wrongMasterPassword" || e.wrongMasterPassword === true;
}

/**
 * Set a new master password after "Remove saved passwords" left the
 * master-password mode with no file (#9017). Leaves the new store unlocked.
 * Rejects when a master password is already set.
 */
export async function setUpMasterPassword(password: string): Promise<void> {
  await invoke("set_up_master_password", { password });
}

/**
 * The saved passwords kept from before a reset (`credentials.enc.reset-*`),
 * newest first (#9017). Names only.
 */
export async function listCredentialResetBackups(): Promise<ResetBackupInfo[]> {
  return await invoke<ResetBackupInfo[]>("list_credential_reset_backups");
}

/**
 * Open the kept file `name` with its old master password and preview merging
 * it into the current store (#9017). Writes nothing. Rejects with a
 * {@link VaultError} (`wrongMasterPassword` for a wrong old password).
 */
export async function previewCredentialResetRestore(
  name: string,
  password: string
): Promise<VaultImportPreview> {
  return await invoke<VaultImportPreview>("preview_credential_reset_restore", {
    name,
    password,
  });
}

/**
 * Merge the kept file `name` into the current store (#9017, all-or-nothing).
 * A password saved since the reset is kept with `"skip"` and replaced only
 * with `"overwrite"`. The kept file stays in place.
 */
export async function restoreCredentialResetBackup(
  name: string,
  password: string,
  strategy: VaultConflictStrategy
): Promise<VaultImportResult> {
  return await invoke<VaultImportResult>("restore_credential_reset_backup", {
    name,
    password,
    strategy,
  });
}

/**
 * Record the first-use storage chooser's "Don't save" (#5187): the user made a
 * choice and keeps credential storage off, so the chooser is not shown again.
 * Choosing a store goes through {@link switchCredentialStore} instead, which
 * records the choice itself. Resolves with the refreshed store status.
 */
export async function markCredentialStorageChosen(): Promise<CredentialStoreStatusInfo> {
  return await invoke<CredentialStoreStatusInfo>("mark_credential_storage_chosen");
}

/** Switch the credential storage backend. Optionally migrates existing credentials. */
export async function switchCredentialStore(
  newMode: string,
  masterPassword?: string
): Promise<SwitchCredentialStoreResult> {
  return await invoke<SwitchCredentialStoreResult>("switch_credential_store", {
    newMode,
    masterPassword: masterPassword ?? null,
  });
}

/** Update the auto-lock timeout for the master password credential store. */
export async function setAutoLockTimeout(minutes: number | null): Promise<void> {
  await invoke("set_auto_lock_timeout", { minutes });
}

// --- OS user verification + biometric unlock (#3433) ---

/** What OS user verification can do here (never prompts). */
export async function getOsAuthInfo(): Promise<OsAuthInfo> {
  return await invoke<OsAuthInfo>("get_os_auth_info");
}

const BIOMETRIC_UNLOCK_ERROR_KINDS: ReadonlySet<string> = new Set<BiometricUnlockError["kind"]>([
  "notEnabled",
  "invalidated",
  "cancelled",
  "authFailed",
  "wrongMasterPassword",
  "storeUnavailable",
  "storeCorrupted",
  "other",
]);

/** Type guard: whether a caught rejection is a structured {@link BiometricUnlockError}. */
export function isBiometricUnlockError(err: unknown): err is BiometricUnlockError {
  if (typeof err !== "object" || err === null) return false;
  const kind = (err as { kind?: unknown }).kind;
  return typeof kind === "string" && BIOMETRIC_UNLOCK_ERROR_KINDS.has(kind);
}

/**
 * Turn on biometric unlock: re-verifies `masterPassword`, then prompts for
 * Touch ID / Windows Hello. Rejects with a {@link BiometricUnlockError}.
 */
export async function enableBiometricUnlock(
  masterPassword: string
): Promise<BiometricUnlockStatus> {
  return await invoke<BiometricUnlockStatus>("enable_biometric_unlock", { masterPassword });
}

/** Turn off biometric unlock (deletes the stored key). */
export async function disableBiometricUnlock(): Promise<BiometricUnlockStatus> {
  return await invoke<BiometricUnlockStatus>("disable_biometric_unlock");
}

/**
 * Unlock the master-password store with Touch ID / Windows Hello. Rejects
 * with a {@link BiometricUnlockError} (`cancelled` when the user dismissed the
 * prompt or chose the master password instead).
 */
export async function unlockCredentialStoreBiometric(): Promise<void> {
  await invoke("unlock_credential_store_biometric");
}

// --- Credential vault export / import ---

const VAULT_ERROR_KINDS: ReadonlySet<string> = new Set<VaultError["kind"]>([
  "wrongPassphrase",
  "invalidFile",
  "unsupportedVersion",
  "weakPassphrase",
  "storeUnavailable",
  "storeLocked",
  "wrongMasterPassword",
  "reauthUnavailable",
  "reauthFailed",
  "other",
]);

/** Type guard: whether a caught rejection is a structured {@link VaultError}. */
export function isVaultError(err: unknown): err is VaultError {
  if (typeof err !== "object" || err === null) return false;
  const kind = (err as { kind?: unknown }).kind;
  return typeof kind === "string" && VAULT_ERROR_KINDS.has(kind);
}

/** Decrypt a vault file and preview the import without writing anything. */
export async function previewCredentialVaultImport(
  json: string,
  passphrase: string
): Promise<VaultImportPreview> {
  return await invoke<VaultImportPreview>("preview_credential_vault_import", { json, passphrase });
}

/** Import a vault file into the current credential store (all-or-nothing). */
export async function importCredentialVault(
  json: string,
  passphrase: string,
  strategy: VaultConflictStrategy
): Promise<VaultImportResult> {
  return await invoke<VaultImportResult>("import_credential_vault", {
    json,
    passphrase,
    strategy,
  });
}

// --- Unified backup and restore ---

/** List every section a backup can carry, with whether it exists here. */
export async function listBackupSections(): Promise<BackupSectionInfo[]> {
  return await invoke<BackupSectionInfo[]>("list_backup_sections");
}

/**
 * Create a backup and return its file text plus a summary.
 *
 * `passphrase` is required when the backup is encrypted or includes the
 * credential vault. `masterPassword` re-authenticates a master-password store
 * when credentials are included. Rejects with a {@link VaultError}.
 */
export async function exportBackup(
  options: BackupExportOptions,
  passphrase: string | null,
  masterPassword: string | null
): Promise<BackupExportResult> {
  return await invoke<BackupExportResult>("export_backup", {
    options,
    passphrase,
    masterPassword,
  });
}

/**
 * Save a backup's text to the path the save dialog returned (#7671). The
 * backend writes it atomically, reads it back and verifies it; on any failure
 * the file already there is left unchanged and this rejects.
 */
export async function saveBackupFile(path: string, json: string): Promise<void> {
  await invoke<void>("save_backup_file", { path, json });
}

/** How {@link saveExportFile} saves a file. */
export interface SaveExportFileOptions {
  /**
   * Make the file private to the user (`0600` on Unix), for an export that may
   * carry credentials. Otherwise the mode of the file it replaces is kept and a
   * new file is readable by others.
   */
  private: boolean;
  /**
   * Save text that is not JSON, such as a CSV, a log or an HTML page (#10200):
   * the same atomic, verified save, without the JSON check.
   */
  plainText?: boolean;
}

/**
 * Save a JSON export's text to the path the save dialog returned (#7687). The
 * backend writes it atomically, reads it back and verifies it; on any failure
 * the file already there is left unchanged and this rejects with a message
 * that says so. Use this, not `writeTextFile`, for any user-chosen file that
 * is not trivially re-created.
 */
export async function saveExportFile(
  path: string,
  text: string,
  options: SaveExportFileOptions
): Promise<void> {
  await invoke<void>("save_export_file", {
    path,
    text,
    privateFile: options.private,
    plainText: options.plainText ?? false,
  });
}

/** Read a backup file's cleartext header (no passphrase needed). */
export async function readBackupHeader(json: string): Promise<BackupHeader> {
  return await invoke<BackupHeader>("read_backup_header", { json });
}

/**
 * What a file that is not a backup is instead (a connections export, an older
 * password export), so Restore backup can offer its import (#6813).
 */
export async function classifyBackupFile(json: string): Promise<OtherFileKind | null> {
  return await invoke<OtherFileKind | null>("classify_backup_file", { json });
}

/** Decrypt a backup and preview the restore without writing anything. */
export async function previewBackupRestore(
  json: string,
  passphrase: string | null
): Promise<BackupRestorePreview> {
  return await invoke<BackupRestorePreview>("preview_backup_restore", { json, passphrase });
}

/** How a restore protects what it changes (#6811). */
export interface RestoreSafetyOptions {
  /** Save a safety copy first, so the restore can be undone (default on). */
  safetyCopy: boolean;
  /** The restored backup's file name, shown in the notice after the restart. */
  source: string | null;
}

/**
 * Restore the chosen parts of a backup (all-or-nothing). When the result says
 * `restartRequired`, call {@link restartAfterBackupRestore} to apply it.
 */
export async function applyBackupRestore(
  json: string,
  passphrase: string | null,
  request: BackupRestoreRequest,
  options: RestoreSafetyOptions = { safetyCopy: true, source: null }
): Promise<BackupRestoreResult> {
  return await invoke<BackupRestoreResult>("apply_backup_restore", {
    json,
    passphrase,
    request,
    safetyCopy: options.safetyCopy,
    source: options.source,
  });
}

/** The one-time notice after a restore that can be undone, or after an undo (#6811). */
export async function getRestoreSafetyNotice(): Promise<RestoreSafetyNotice | null> {
  return await invoke<RestoreSafetyNotice | null>("get_restore_safety_notice");
}

/**
 * The last restore's kept safety copy, also after its notice was closed, so
 * Settings ▸ Backup & restore can still undo that restore (#7895).
 */
export async function getKeptRestoreSafetyCopy(): Promise<RestoreSafetyNotice | null> {
  return await invoke<RestoreSafetyNotice | null>("get_kept_restore_safety_copy");
}

/** Close the restore notice; the safety copy is kept. */
export async function dismissRestoreSafetyNotice(): Promise<void> {
  await invoke("dismiss_restore_safety_notice");
}

/** Delete the last restore's safety copy. */
export async function deleteRestoreSafetyCopy(): Promise<void> {
  await invoke("delete_restore_safety_copy");
}

/**
 * Undo the last restore from its safety copy. When the result says
 * `restartRequired`, call {@link restartAfterBackupRestore} to apply it.
 */
export async function undoBackupRestore(): Promise<BackupRestoreResult> {
  return await invoke<BackupRestoreResult>("undo_backup_restore");
}

/** What the last restores left switched off and nobody has dealt with (#6056). */
export async function listRestoredOff(): Promise<RestoredStart[]> {
  return await invoke<RestoredStart[]>("list_restored_off");
}

/** The user has dealt with what the last restores left switched off. */
export async function dismissRestoredOff(): Promise<void> {
  await invoke("dismiss_restored_off");
}

/** Restart termiHub so a staged restore is applied before any store loads. */
export async function restartAfterBackupRestore(): Promise<void> {
  await invoke("restart_after_backup_restore");
}

/**
 * A credential kind the frontend can store/resolve/remove. Mirrors the backend
 * `CredentialType` string forms. `sudo_password` (#1327) backs the elevated
 * edit mode's opt-in persistence (#1329).
 *
 * Deliberately hand-written (#3088): these are the `Display` / `parse_credential_type`
 * string forms the commands take as a plain `String`, not the enum's serde form.
 */
export type CredentialType = "password" | "key_passphrase" | "sudo_password";

/**
 * Store a credential for a connection (e.g., after entering it via the password prompt).
 *
 * `sourceFile` is the external connection file the connection lives in
 * (`null`/omitted for the main store): saved secrets are scoped by file, so a
 * same-named connection in another file keeps its own (#3591).
 */
export async function storeCredential(
  connectionId: string,
  credentialType: CredentialType,
  value: string,
  sourceFile?: string | null
): Promise<void> {
  await invoke("store_credential", {
    connectionId,
    credentialType,
    value,
    sourceFile: sourceFile ?? null,
  });
}

/**
 * Resolve a stored credential for a connection. Returns the value or null if
 * not found. `sourceFile` scopes the lookup as in {@link storeCredential}.
 */
export async function resolveCredential(
  connectionId: string,
  credentialType: CredentialType,
  sourceFile?: string | null
): Promise<string | null> {
  return await invoke<string | null>("resolve_credential", {
    connectionId,
    credentialType,
    sourceFile: sourceFile ?? null,
  });
}

/**
 * A saved connection's schema secrets other than `password` (#4289): the
 * top-level secret fields by settings key (e.g. the VNC `sshPassword`) and
 * inline jump-host hop passwords by hop identity (`user@host:port`).
 */
export interface FieldSecrets {
  fields?: Record<string, string>;
  hops?: Record<string, string>;
}

/**
 * Resolve the field secrets stored for a saved connection (#4429). Returns
 * `null` when the store cannot be read (locked or unavailable).
 * `sourceFile` scopes the lookup as in {@link storeCredential}.
 */
export async function resolveFieldSecrets(
  connectionId: string,
  sourceFile?: string | null
): Promise<FieldSecrets | null> {
  return await invoke<FieldSecrets | null>("resolve_field_secrets", {
    connectionId,
    sourceFile: sourceFile ?? null,
  });
}

/**
 * Store field secrets a connect prompt collected, merged over the ones
 * already stored for the connection (#4429).
 */
export async function storeFieldSecrets(
  connectionId: string,
  secrets: FieldSecrets,
  sourceFile?: string | null
): Promise<void> {
  await invoke("store_field_secrets", {
    connectionId,
    sourceFile: sourceFile ?? null,
    secrets,
  });
}

/**
 * The names — never the values — of a saved connection's stored field secrets
 * (#4431): top-level secret settings keys and inline-hop identities.
 */
export interface StoredFieldSecretKeys {
  fields: string[];
  hops: string[];
}

/**
 * List which field secrets are stored for a saved connection, names only
 * (#4431). Returns `null` when the store cannot be read (locked or
 * unavailable). `sourceFile` scopes the lookup as in {@link storeCredential}.
 */
export async function listStoredFieldSecretKeys(
  connectionId: string,
  sourceFile?: string | null
): Promise<StoredFieldSecretKeys | null> {
  return await invoke<StoredFieldSecretKeys | null>("list_stored_field_secret_keys", {
    connectionId,
    sourceFile: sourceFile ?? null,
  });
}

/**
 * Remove exactly the named stored field secrets of a saved connection
 * (`fields` by settings key, `hops` by hop identity), keeping the others
 * (#4431). `sourceFile` scopes the key as in {@link storeCredential}.
 */
export async function clearFieldSecrets(
  connectionId: string,
  cleared: StoredFieldSecretKeys,
  sourceFile?: string | null
): Promise<void> {
  await invoke("clear_field_secrets", {
    connectionId,
    sourceFile: sourceFile ?? null,
    fields: cleared.fields,
    hops: cleared.hops,
  });
}

// --- Portable mode commands ---

/** Return the current app mode (portable vs. installed) and the data directory path. */
export async function getAppMode(): Promise<AppModeInfo> {
  return await invoke<AppModeInfo>("get_app_mode");
}

/**
 * The directory this running app keeps its settings and connections in, in
 * both installed and portable mode (#7140).
 */
export async function getConfigDir(): Promise<string> {
  return await invoke<string>("get_config_dir");
}

/** List config files present in a given directory. */
export async function listConfigFiles(dir: string): Promise<ConfigFileStatus[]> {
  return await invoke<ConfigFileStatus[]>("list_config_files", { dir });
}

/**
 * Export the currently active config files to a portable data directory.
 *
 * @param destDir - Destination directory (the portable `data/` folder).
 * @param files - List of file names to copy (e.g. `["connections.json", "settings.json"]`).
 */
export async function exportConfigToPortable(
  destDir: string,
  files: string[]
): Promise<ConfigMigrationResult> {
  return await invoke<ConfigMigrationResult>("export_config_to_portable", { destDir, files });
}

/**
 * Import config files from a portable data directory into the current config directory.
 *
 * @param srcDir - Source directory (the portable `data/` folder).
 * @param files - List of file names to copy (e.g. `["connections.json", "settings.json"]`).
 */
export async function importConfigFromPortable(
  srcDir: string,
  files: string[]
): Promise<ConfigMigrationResult> {
  return await invoke<ConfigMigrationResult>("import_config_from_portable", { srcDir, files });
}

// ─── App info ──────────────────────────────────────────────────────────────

/** Return build-time info: version (with `-dev` suffix in dev builds), git hash, and dev flag. */
export async function getAppInfo(): Promise<AppInfo> {
  return await invoke<AppInfo>("get_app_info");
}

/**
 * Return the bundled third-party license notices (THIRD_PARTY_NOTICES.txt), or
 * `null` when this build does not bundle them (dev builds).
 */
export async function getThirdPartyNotices(): Promise<string | null> {
  return await invoke<string | null>("get_third_party_notices");
}

// ─── Update checker ────────────────────────────────────────────────────────

/** Check GitHub for a newer termiHub release. Pass `force: true` to bypass the 1-hour rate limit. */
export async function checkForUpdates(force: boolean): Promise<UpdateInfo> {
  return await invoke<UpdateInfo>("check_for_updates", { force });
}

/**
 * Download and verify the in-app update to `expectedVersion` (#5758). Rejects
 * when this install updates from the release page, when the signed manifest
 * offers another version, or when the signature does not verify. Installs
 * nothing. A rejection is an `AppUpdateError` (`{ kind, message }`, #6898).
 */
export async function downloadAppUpdate(expectedVersion: string): Promise<void> {
  await invoke("download_app_update", { expectedVersion });
}

/**
 * Install the downloaded update and restart termiHub (#5758). A rejection is an
 * `AppUpdateError` (`{ kind, message }`, #6898).
 */
export async function installAppUpdateAndRestart(): Promise<void> {
  await invoke("install_app_update_and_restart");
}

/** Persist the user's choice to skip a specific release version. */
export async function skipUpdateVersion(version: string): Promise<void> {
  await invoke("skip_update_version", { version });
}

/** Clear any previously skipped version so the user is reminded again. */
export async function clearSkippedVersion(): Promise<void> {
  await invoke("clear_skipped_version");
}

/** Persist the auto-check preference. */
export async function setUpdateAutoCheck(enabled: boolean): Promise<void> {
  await invoke("set_update_auto_check", { enabled });
}

// ─── Plugin manager ────────────────────────────────────────────────────────
//
// Typed wrappers over the `PluginManager` Tauri commands. The command
// surface is defined by the backend plugin manager;
// these wrappers give the store a typed entry point independent of when that
// backend lands.

/** List all installed plugins with their current install/runtime state. */
export async function listPlugins(): Promise<InstalledPlugin[]> {
  return await invoke<InstalledPlugin[]>("list_plugins");
}

/**
 * Preview a `.termihub-plugin` package for the install dialog (#3507): its
 * validated manifest plus this computer's platform and whether the package
 * supports it. Unlike {@link validatePlugin}, a multi-platform package lacking
 * this platform is not an error, so the dialog can explain it.
 */
export async function previewPlugin(filePath: string): Promise<PluginPackagePreview> {
  return await invoke<PluginPackagePreview>("preview_plugin", { path: filePath });
}

/** This computer's Rust target triple, as plugin native libraries are keyed (#3507). */
export async function getPluginHostPlatform(): Promise<string> {
  return await invoke<string>("get_plugin_host_platform");
}

/**
 * Assess the trust of a `.termihub-plugin` package (open it, verify its
 * signature, consult the trust store) so the install dialog can render the right
 * provenance banner before the user commits.
 */
export async function assessPluginTrust(filePath: string): Promise<PluginTrustInfo> {
  return await invoke<PluginTrustInfo>("assess_plugin_trust", { path: filePath });
}

/**
 * Install a `.termihub-plugin` package from `filePath`, returning the installed
 * record.
 *
 * The install is gated on the package's assessed trust: an unsigned package
 * requires `acceptUntrusted` (the user saw the untrusted-source warning); a
 * signed-but-unknown package pins its key when `trustPublisher` is set
 * (trust-on-first-use); a tampered package is refused; a verified publisher
 * installs with no risk gate.
 *
 * Replacing an installed plugin with an older version, a different build of the
 * same version, or an uncomparable version resolves to `confirmationRequired`
 * (nothing changed) unless `confirmVersionChange` is set.
 *
 * Replacing a plugin signed by one key with a package signed by another, or
 * with an unsigned package, resolves to `signerConfirmationRequired` (nothing
 * changed) unless `confirmSignerChange` is set (#3489).
 */
export async function installPlugin(
  filePath: string,
  acceptUntrusted: boolean,
  trustPublisher: boolean,
  confirmVersionChange = false,
  confirmSignerChange = false
): Promise<InstallPluginResult> {
  return await invoke<InstallPluginResult>("install_plugin", {
    path: filePath,
    acceptUntrusted,
    trustPublisher,
    confirmVersionChange,
    confirmSignerChange,
  });
}

/**
 * Check installed plugins that declare an `updateUrl` (or only `pluginId`) for a
 * newer version. Never downloads or installs anything.
 */
export async function checkPluginUpdates(pluginId?: string): Promise<PluginUpdateCheckResult[]> {
  return await invoke<PluginUpdateCheckResult[]>("check_plugin_updates", {
    pluginId: pluginId ?? null,
  });
}

/**
 * Download the update offered for `pluginId`, verify its SHA-256, id and
 * version, and return the local package path. It is **not** installed: pass the
 * path through the normal install flow (validate → trust → confirm).
 */
export async function downloadPluginUpdate(pluginId: string): Promise<string> {
  return await invoke<string>("download_plugin_update", { pluginId });
}

/**
 * Fetch the configured curated plugin index in the backend and
 * evaluate each entry's compatibility with this computer. Never downloads or
 * installs a plugin.
 */
export async function fetchPluginIndex(): Promise<PluginIndexResult> {
  return await invoke<PluginIndexResult>("fetch_plugin_index");
}

/**
 * Download the package the plugin index lists for `pluginId` on this computer,
 * verify its SHA-256 (from a fresh backend fetch of the index), id and version,
 * and return the local package path. It is **not** installed: pass the path
 * through the normal install flow (validate → trust → confirm).
 */
export async function downloadPluginFromIndex(pluginId: string): Promise<string> {
  return await invoke<string>("download_plugin_from_index", { pluginId });
}

/**
 * Download a `.termihub-plugin` from an HTTPS `url`, verify it against the
 * expected `sha256`, validate it, and return the local package path. It is
 * **not** installed: pass the path through the normal install flow.
 */
export async function downloadPluginFromUrl(url: string, sha256: string): Promise<string> {
  return await invoke<string>("download_plugin_from_url", { url, sha256 });
}

/** List every trusted publisher key (bundled and user-pinned). */
export async function listTrustedPublishers(): Promise<TrustedPublisher[]> {
  return await invoke<TrustedPublisher[]>("list_trusted_publishers");
}

/** Revoke (remove) a user-pinned publisher key by its `keyId`. */
export async function revokeTrustedPublisher(keyId: string): Promise<void> {
  await invoke("revoke_trusted_publisher", { keyId });
}

// ─── Native-plugin trust gate ────────────────────────────────────────────────
//
// Native plugins are third-party native code. They run in a sandboxed plugin
// process (ADR-19), stay default-OFF, and load only after an explicit
// per-plugin trust acknowledgment bound to the exact backend-library hash.

/** Fetch the native-plugin trust state (global switch, disclosure, acknowledgments). */
export async function getNativePluginTrust(): Promise<NativePluginTrust> {
  return await invoke<NativePluginTrust>("get_native_plugin_trust");
}

/**
 * Turn the global native-plugin switch on or off. Takes effect live: enabling
 * loads acknowledged native plugins; disabling unloads every native plugin.
 */
export async function setNativePluginsEnabled(enabled: boolean): Promise<void> {
  await invoke("set_native_plugins_enabled", { enabled });
}

/** Options for {@link acknowledgeNativePlugin}. */
export interface AcknowledgeNativePluginOptions {
  /**
   * Record the user's explicit acceptance that the plugin's build toolchain
   * cannot be verified. Only a plugin built for native ABI 1.0 needs it; the
   * host refuses such a plugin otherwise (#3576).
   */
  acceptUnverifiedToolchain?: boolean;
  /**
   * Record the user's explicit acceptance that this system cannot apply every
   * OS sandbox layer to the plugin (`reducedIsolationAccepted`, #4188). The
   * host refuses a plugin with reduced isolation otherwise.
   */
  acceptReducedIsolation?: boolean;
}

/**
 * Acknowledge trust for the native plugin `id`, binding consent to the
 * `binding` the trust surface rendered (`InstalledPlugin.trustSnapshot`), and
 * load it. Returns the refreshed installed-plugin record.
 *
 * The host refuses with a {@link NativeTrustAckError} when `binding` is absent
 * or in an old format (`binding_missing`), or when the plugin on disk no longer
 * matches it — its library or requested access changed since it was shown
 * (`binding_changed`, #4419). See {@link isTrustBindingRefusal}.
 */
export async function acknowledgeNativePlugin(
  id: string,
  binding: NativeTrustSnapshot | undefined,
  options: AcknowledgeNativePluginOptions = {}
): Promise<InstalledPlugin> {
  return await invoke<InstalledPlugin>("acknowledge_native_plugin", {
    id,
    binding: binding ?? null,
    acceptUnverifiedToolchain: options.acceptUnverifiedToolchain ?? false,
    acceptReducedIsolation: options.acceptReducedIsolation ?? false,
  });
}

/**
 * Whether `err` is the host refusing a native trust acknowledgement because
 * the binding the user was shown is missing or no longer matches the plugin on
 * disk (#4419). The trust surface then re-fetches and shows the current state.
 */
export function isTrustBindingRefusal(err: unknown): err is NativeTrustAckError {
  if (typeof err !== "object" || err === null || !("code" in err)) return false;
  const code = (err as { code: unknown }).code;
  return code === "binding_changed" || code === "binding_missing";
}

/** Revoke trust for the native plugin `id` and unload it immediately. */
export async function revokeNativePluginTrust(id: string): Promise<void> {
  await invoke("revoke_native_plugin_trust", { id });
}

/** Uninstall the plugin with the given id. */
export async function uninstallPlugin(pluginId: string): Promise<void> {
  await invoke("uninstall_plugin", { id: pluginId });
}

/** Enable (activate) the plugin with the given id. */
export async function enablePlugin(pluginId: string): Promise<void> {
  await invoke("enable_plugin", { id: pluginId });
}

/** Disable the plugin with the given id. */
export async function disablePlugin(pluginId: string): Promise<void> {
  await invoke("disable_plugin", { id: pluginId });
}

/**
 * Read a plugin's stored settings as a flat key→value object (empty when the
 * user has never configured it). Keys are the plugin's declared `settings` keys;
 * values are the raw JSON the host persisted in `plugin-settings.json`.
 */
export async function getPluginSettings(pluginId: string): Promise<Record<string, JsonValue>> {
  return await invoke<Record<string, JsonValue>>("get_plugin_settings", { id: pluginId });
}

/** Replace a plugin's stored settings with `settings` (a flat key→value object). */
export async function updatePluginSettings(
  pluginId: string,
  settings: Record<string, JsonValue>
): Promise<void> {
  await invoke("update_plugin_settings", { id: pluginId, settings });
}

/**
 * Read a file from inside an installed plugin's directory (theme JSON, JS entry
 * point, …). `path` is relative to `plugins/<id>/`; the backend refuses
 * traversal. Returns the raw bytes; text consumers decode as UTF-8.
 */
export async function readPluginFile(pluginId: string, path: string): Promise<Uint8Array> {
  const b64 = await invoke<string>("read_plugin_file", { id: pluginId, path });
  return base64ToBytes(b64);
}
