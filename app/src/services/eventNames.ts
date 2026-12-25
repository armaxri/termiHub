/**
 * Names of the Tauri events the frontend subscribes to via the wrappers in
 * `events.ts` (and `TerminalView`'s `agent-state-change` listener).
 *
 * Kept in this dependency-free module so components can import a name without
 * pulling in `events.ts`, and so `eventContract.test.ts` can enumerate them and
 * check each one against the event names the Rust backend actually emits
 * (`app/src/test/fixtures/wire/events.json`, #4344).
 */
export const TAURI_EVENT = {
  appUpdateDownloadProgress: "app-update-download-progress",
  terminalOutput: "terminal-output",
  remoteDesktopClipboard: "remote-desktop-clipboard",
  remoteDesktopState: "remote-desktop-state",
  remoteDesktopCertPrompt: "remote-desktop-cert-prompt",
  connectionTestCertPrompt: "connection-test-cert-prompt",
  sshHostKeyPrompt: "ssh-host-key-prompt",
  sshHostKeyPromptClosed: "ssh-host-key-prompt-closed",
  sshHostKeyTrusted: "ssh-host-key-trusted",
  sshKeyboardInteractivePrompt: "ssh-keyboard-interactive-prompt",
  sshKeyboardInteractivePromptClosed: "ssh-keyboard-interactive-prompt-closed",
  agentCrashNoticesChanged: "agent-crash-notices-changed",
  terminalExit: "terminal-exit",
  sessionOwnershipChanged: "session-ownership-changed",
  pluginChanged: "plugin-changed",
  sessionOwnershipSuperseded: "session-ownership-superseded",
  agentSetupProgress: "agent-setup-progress",
  agentUpdateAvailable: "agent-update-available",
  remoteAgentUpdatePending: "remote-agent-update-pending",
  agentUpdateReconnect: "agent-update-reconnect",
  vscodeEditComplete: "vscode-edit-complete",
  localFileChanged: "local-file-changed",
  localDirChanged: "local-dir-changed",
  logEntry: "log-entry",
  credentialStoreLocked: "credential-store-locked",
  credentialStoreUnlocked: "credential-store-unlocked",
  recoveryWarningsAvailable: "recovery-warnings-available",
  credentialStoreStatusChanged: "credential-store-status-changed",
  credentialStoreUnlockNeeded: "credential-store-unlock-needed",
  persistentSessionStateChanged: "persistent-session-state-changed",
  connectionIdsChanged: "connection-ids-changed",
  jumpHostHopStatus: "jump-host-hop-status",
  connectProgress: "connect-progress",
  initialCommandHeld: "initial-command-held",
  serialAdvisory: "serial-advisory",
  autoLoginFailure: "auto-login-failure",
  terminalInputRefused: "terminal-input-refused",
  jumpHostProbeComplete: "jump-host-probe-complete",
  transferProgress: "transfer-progress",
  xServerProgress: "x-server-progress",
  spawnRequest: "spawn-request",
  spawnPickerRequested: "spawn-picker-requested",
  xServerConsentNeeded: "x-server-consent-needed",
  xServerConnectFailed: "x-server-connect-failed",
  agentStateChange: "agent-state-change",
} as const;
