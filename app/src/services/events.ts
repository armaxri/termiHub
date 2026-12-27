/**
 * Tauri event listener setup.
 */

import { frontendLog } from "@/utils/frontendLog";
import { listen, UnlistenFn } from "@tauri-apps/api/event";
import type { AppUpdateProgress } from "@/types/generated/AppUpdateProgress";
import { TAURI_EVENT } from "./eventNames";
import { LogEntry } from "@/types/terminal";
import { CredentialStoreStatusInfo } from "@/types/credential";
import { XServerConsentRequest, XServerError, XServerProgress } from "@/types/xserver";
import type { SshHostKeyPromptClosedPayload, SshHostKeyPromptPayload } from "@/types/sshHostKey";
import type { ConnectionIdChange } from "@/types/connection";
import type {
  SshKeyboardInteractivePromptClosedPayload,
  SshKeyboardInteractivePromptPayload,
} from "@/types/sshKeyboardInteractive";
import type { TransferProgress } from "@/services/api";
import type { AgentCrashNotice } from "@/types/diagnostics";
import type {
  RemoteDesktopClipboardPayload,
  RemoteDesktopStatePayload,
  RemoteDesktopCertPromptPayload,
} from "@/types/remoteDesktop";
// Wire event payloads generated from their Rust source of truth (the emitting
// structs in `app/src-tauri/src/`) via ts-rs (#3088),
// replacing the hand-written mirror interfaces this file used to declare.
import type { TerminalOutputEvent } from "@/types/generated/TerminalOutputEvent";
import type { AutoLoginFailure } from "@/types/generated/AutoLoginFailure";
import type { TerminalExitEvent } from "@/types/generated/TerminalExitEvent";
import type { SessionEndCause } from "@/types/generated/SessionEndCause";
import type { SerialPortAdvisory } from "@/types/generated/SerialPortAdvisory";
import type { PersistentSessionStateEvent } from "@/types/generated/PersistentSessionStateEvent";
import type { OwnershipSupersededPayload } from "@/types/generated/OwnershipSupersededPayload";
import type { AgentSetupProgress } from "@/types/generated/AgentSetupProgress";
import type { AgentUpdateAvailableEvent } from "@/types/generated/AgentUpdateAvailableEvent";
import type { RemoteAgentUpdatePendingEvent } from "@/types/generated/RemoteAgentUpdatePendingEvent";
import type { AgentUpdateReconnectEvent } from "@/types/generated/AgentUpdateReconnectEvent";
import type { VscodeEditCompleteEvent } from "@/types/generated/VscodeEditCompleteEvent";
import type { LocalFileChangedPayload } from "@/types/generated/LocalFileChangedPayload";
import type { LocalDirChangedPayload } from "@/types/generated/LocalDirChangedPayload";
import type { HopStatusPayload } from "@/types/generated/HopStatusPayload";
import type { ConnectProgressEvent } from "@/types/generated/ConnectProgressEvent";
import type { SshHostKeyTrustedEvent } from "@/types/generated/SshHostKeyTrustedEvent";
import type { InitialCommandHeldEvent } from "@/types/generated/InitialCommandHeldEvent";
import type { TerminalInputRefusedEvent } from "@/types/generated/TerminalInputRefusedEvent";
import type { ProbeCompletePayload } from "@/types/generated/ProbeCompletePayload";
import type { SpawnRequest } from "@/types/generated/SpawnRequest";

/**
 * Decode a base64 (standard alphabet, padded) string into a `Uint8Array`.
 *
 * Exact inverse of the backend's base64 encoding of terminal-output bytes
 * (`serialize_bytes_base64` in `app/src-tauri/src/session/manager.rs`). Byte-for-byte
 * faithful for all values 0x00–0xFF (high bytes and UTF-8 multi-byte sequences
 * survive intact); an empty string decodes to a zero-length array (#2072).
 */
export function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * Encode bytes as a base64 (standard alphabet, padded) string.
 *
 * Exact inverse of {@link base64ToBytes} and of the Rust `encode_file_bytes` /
 * `serialize_bytes_base64` encoders. Byte-for-byte faithful for all values
 * 0x00–0xFF (high bytes and non-UTF8 sequences survive intact); an empty array
 * encodes to the empty string. Used to ship file bytes over IPC as a compact
 * base64 string instead of serde's JSON number-array (~4x bloat), on the
 * `session_write_file` write path.
 *
 * Chunks the `String.fromCharCode` calls to avoid the argument-count limit that
 * a single spread over a multi-megabyte buffer would hit.
 */
export function bytesToBase64(bytes: Uint8Array | number[]): string {
  const arr = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < arr.length; i += chunkSize) {
    binary += String.fromCharCode(...arr.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

/** Subscribe to terminal output events */
export async function onTerminalOutput(
  callback: (sessionId: string, data: Uint8Array) => void
): Promise<UnlistenFn> {
  return await listen<TerminalOutputEvent>(TAURI_EVENT.terminalOutput, (event) => {
    const { session_id, data } = event.payload;
    callback(session_id, base64ToBytes(data));
  });
}

/** Subscribe to download progress of an in-app update (#5758). */
export async function onAppUpdateDownloadProgress(
  callback: (payload: AppUpdateProgress) => void
): Promise<UnlistenFn> {
  return await listen<AppUpdateProgress>(TAURI_EVENT.appUpdateDownloadProgress, (event) => {
    callback(event.payload);
  });
}

/** Subscribe to remote-desktop clipboard events (remote → local text). */
export async function onRemoteDesktopClipboard(
  callback: (payload: RemoteDesktopClipboardPayload) => void
): Promise<UnlistenFn> {
  return await listen<RemoteDesktopClipboardPayload>(
    TAURI_EVENT.remoteDesktopClipboard,
    (event) => {
      callback(event.payload);
    }
  );
}

/** Subscribe to remote-desktop lifecycle state events. */
export async function onRemoteDesktopState(
  callback: (payload: RemoteDesktopStatePayload) => void
): Promise<UnlistenFn> {
  return await listen<RemoteDesktopStatePayload>(TAURI_EVENT.remoteDesktopState, (event) => {
    callback(event.payload);
  });
}

/**
 * Subscribe to interactive server-certificate trust prompts (#1767). Fires when
 * an RDP host presents an untrusted (unknown or changed) certificate; the caller
 * filters by `payload.session_id` and shows the accept/reject dialog.
 */
export async function onRemoteDesktopCertPrompt(
  callback: (payload: RemoteDesktopCertPromptPayload) => void
): Promise<UnlistenFn> {
  return await listen<RemoteDesktopCertPromptPayload>(
    TAURI_EVENT.remoteDesktopCertPrompt,
    (event) => {
      callback(event.payload);
    }
  );
}

/**
 * Subscribe to the certificate review a Test connection asks for (#4510). Fires
 * when an interactive RDP Test meets a certificate the trust store does not
 * trust yet; the payload has the remote-desktop cert prompt shape with
 * `session_id` set to the test's `connectId`. Answer it with
 * `testConnectionCertDecision`.
 */
export async function onConnectionTestCertPrompt(
  callback: (payload: RemoteDesktopCertPromptPayload) => void
): Promise<UnlistenFn> {
  return await listen<RemoteDesktopCertPromptPayload>(
    TAURI_EVENT.connectionTestCertPrompt,
    (event) => {
      callback(event.payload);
    }
  );
}

/**
 * Subscribe to interactive SSH host-key trust prompts (#1959). Fires when an SSH
 * server presents an untrusted (unknown or changed) host key; the global
 * `SshHostKeyPrompt` dialog shows the SHA-256 fingerprint and routes the verdict
 * back via `sshHostKeyDecision`.
 */
export async function onSshHostKeyPrompt(
  callback: (payload: SshHostKeyPromptPayload) => void
): Promise<UnlistenFn> {
  return await listen<SshHostKeyPromptPayload>(TAURI_EVENT.sshHostKeyPrompt, (event) => {
    callback(event.payload);
  });
}

/**
 * Subscribe to "prompt no longer awaited" notices for host-key trust prompts
 * (#5185) — the connect that raised the prompt was aborted or timed out, so
 * the dialog for that `prompt_id` must close (an answer would be ignored).
 */
export async function onSshHostKeyPromptClosed(
  callback: (payload: SshHostKeyPromptClosedPayload) => void
): Promise<UnlistenFn> {
  return await listen<SshHostKeyPromptClosedPayload>(
    TAURI_EVENT.sshHostKeyPromptClosed,
    (event) => {
      callback(event.payload);
    }
  );
}

/**
 * Subscribe to "host key accepted" reports (#5669): a terminal tab's connect
 * (`owner` = `${tabId}:${retryCount}`) accepted a host key, with how it was
 * trusted — for the status-bar SSH chip's tooltip.
 */
export async function onSshHostKeyTrusted(
  callback: (payload: SshHostKeyTrustedEvent) => void
): Promise<UnlistenFn> {
  return await listen<SshHostKeyTrustedEvent>(TAURI_EVENT.sshHostKeyTrusted, (event) => {
    callback(event.payload);
  });
}

/**
 * Subscribe to SSH keyboard-interactive (OTP / 2FA / PAM) prompts (#3371). The
 * global `SshKeyboardInteractivePrompt` dialog collects the answers and replies
 * via `sshKeyboardInteractiveRespond`.
 */
export async function onSshKeyboardInteractivePrompt(
  callback: (payload: SshKeyboardInteractivePromptPayload) => void
): Promise<UnlistenFn> {
  return await listen<SshKeyboardInteractivePromptPayload>(
    TAURI_EVENT.sshKeyboardInteractivePrompt,
    (event) => {
      callback(event.payload);
    }
  );
}

/**
 * Subscribe to "prompt no longer awaited" notices for keyboard-interactive
 * prompts (#3371) — the connect was cancelled or timed out, so the dialog for
 * that `prompt_id` must close.
 */
export async function onSshKeyboardInteractivePromptClosed(
  callback: (payload: SshKeyboardInteractivePromptClosedPayload) => void
): Promise<UnlistenFn> {
  return await listen<SshKeyboardInteractivePromptClosedPayload>(
    TAURI_EVENT.sshKeyboardInteractivePromptClosed,
    (event) => {
      callback(event.payload);
    }
  );
}

/**
 * Subscribe to changes of the pending "agent crashed since last connect"
 * notices (#3593). The payload is the full current list.
 */
export async function onAgentCrashNoticesChanged(
  callback: (notices: AgentCrashNotice[]) => void
): Promise<UnlistenFn> {
  return await listen<AgentCrashNotice[]>(TAURI_EVENT.agentCrashNoticesChanged, (event) => {
    callback(event.payload);
  });
}

/**
 * Listen for backend `session → window` ownership changes (#1985): a window
 * claimed or released a session, or a window was destroyed and its sessions
 * released. Fires with no payload — the listener refetches the ownership map so
 * a non-owning window learns of a sibling's claim immediately (push), rather
 * than only once a `transfer-progress` event happens to flow.
 */
export async function onSessionOwnershipChanged(callback: () => void): Promise<UnlistenFn> {
  return await listen(TAURI_EVENT.sessionOwnershipChanged, () => callback());
}

/**
 * Listen for backend `plugin-changed` events: the installed-plugin set or a
 * plugin's state changed (install / uninstall / enable / disable, or a native
 * plugin trust change — #3296). Fires with no payload; the listener re-fetches
 * the plugin list so derived UI (e.g. the sidebar's missing-plugin marker,
 * #3344) updates live.
 */
export async function onPluginsChanged(callback: () => void): Promise<UnlistenFn> {
  return await listen(TAURI_EVENT.pluginChanged, () => callback());
}

/** Payload for {@link onSessionOwnershipSuperseded}. */
export type SessionOwnershipSupersededPayload = OwnershipSupersededPayload;

/**
 * Listen for a **targeted** `session-ownership-superseded` event:
 * another window just claimed a session this window was rendering, so this window
 * has silently lost the right to resize that session's terminal (the backend
 * `may_resize` guard now denies it). The backend emits this only to the
 * superseded window, so it can explain the otherwise-mysterious "my terminal
 * won't resize" to the user. Ownership/resize semantics are unchanged — this is
 * purely an observability signal.
 */
export async function onSessionOwnershipSuperseded(
  callback: (payload: SessionOwnershipSupersededPayload) => void
): Promise<UnlistenFn> {
  return await listen<SessionOwnershipSupersededPayload>(
    TAURI_EVENT.sessionOwnershipSuperseded,
    (event) => callback(event.payload)
  );
}

/**
 * Singleton dispatcher that registers one global Tauri listener for each
 * terminal event type and routes events to per-session callbacks via Map
 * lookup. This replaces the O(N) fan-out pattern where each Terminal
 * component registered its own global listener.
 *
 * Multiple subscribers per session are supported (needed for persistent
 * sessions where several tabs can attach to the same backend process).
 */
/**
 * A `terminal-exit` subscriber: the exit code (`null` when unknown, as for a
 * dropped link) and why the link ended on its own, when the backend knows
 * (#5696).
 */
export type TerminalExitCallback = (
  exitCode: number | null,
  endCause: SessionEndCause | null
) => void;

/** Where a chunk of output starts (#5990): in which stream of the session, and at which byte. */
export type OutputPosition = Pick<TerminalOutputEvent, "offset" | "epoch">;

/** A `terminal-output` subscriber: the bytes and where they start. */
export type TerminalOutputCallback = (data: Uint8Array, position: OutputPosition) => void;

/** One output event, kept for a later subscriber. */
export interface OutputChunk {
  data: Uint8Array;
  /** Where `data` starts. */
  position: OutputPosition;
}

/** A session's output, collected for one tab ({@link TerminalOutputDispatcher.holdOutput}). */
export interface OutputHold {
  /** End the hold and take what it collected, in order. */
  drain: () => OutputChunk[];
  /** End the hold without showing it (the tab went away). */
  release: () => void;
}

/** An exit subscriber and the stream it shows, if it says. */
interface ExitSubscriber {
  callback: TerminalExitCallback;
  streamEpoch?: () => number;
}

/** Whether the exit of stream `epoch` (`null`: not said) ends what `sub` shows. */
function endsStream(sub: ExitSubscriber, epoch: number | null): boolean {
  return epoch === null || !sub.streamEpoch || epoch >= sub.streamEpoch();
}

export class TerminalOutputDispatcher {
  private outputCallbacks = new Map<string, Set<TerminalOutputCallback>>();
  private exitCallbacks = new Map<string, Set<ExitSubscriber>>();
  /**
   * The newest output stream seen of each session (#6032): an exit of an older
   * one is on its way late and ends nothing.
   */
  private newestEpoch = new Map<string, number>();
  /** Buffer output for sessions whose subscriber hasn't registered yet. */
  private pendingOutput = new Map<string, OutputChunk[]>();
  /** The output collected for each tab that holds a session (#5990). */
  private heldOutput = new Map<string, Set<OutputChunk[]>>();
  /**
   * Per-session cap on pre-subscribe buffered output (bytes). A session that
   * emits a lot of output before (or without) a subscriber registering would
   * otherwise grow its buffer without bound; past this ceiling the oldest chunks
   * are dropped so long-lived sessions cannot leak memory here (#2073).
   */
  private static readonly MAX_PENDING_OUTPUT_BYTES = 256 * 1024;
  /** Buffer exit events for sessions whose subscriber hasn't registered yet. */
  private pendingExit = new Map<
    string,
    { exitCode: number | null; endCause: SessionEndCause | null; epoch: number | null }
  >();
  private unlistenOutput: UnlistenFn | null = null;
  private unlistenExit: UnlistenFn | null = null;
  /**
   * Optional observer of every raw (still base64-encoded) output chunk — the
   * on-output-match workflow trigger tap (#3791). Called before decoding with
   * the payload string only, so an installed tap costs one call per chunk and
   * no tap costs a null check. The tap must stay O(1); it defers its work.
   */
  private outputTap: ((sessionId: string, encoded: string) => void) | null = null;
  private initPromise: Promise<void> | null = null;
  private initGeneration = 0;

  /**
   * Register global Tauri event listeners. Safe to call from multiple sites —
   * the first call triggers initialization and subsequent calls return the
   * same promise, guaranteeing listeners are registered before resolving.
   *
   * Uses a generation counter to handle the async race condition caused by
   * React StrictMode's mount → unmount → remount cycle: if destroy() is called
   * while the async listen() calls are still pending, the resolved listeners
   * are immediately unregistered instead of leaking as duplicates.
   */
  async init(): Promise<void> {
    if (this.initPromise) return this.initPromise;
    this.initPromise = this.doInit();
    return this.initPromise;
  }

  private async doInit(): Promise<void> {
    const gen = this.initGeneration;

    const unlistenOutput = await listen<TerminalOutputEvent>(
      TAURI_EVENT.terminalOutput,
      (event) => {
        const { session_id, data, offset, epoch } = event.payload;
        this.outputTap?.(session_id, data);
        const cbs = this.outputCallbacks.get(session_id);
        const chunk = base64ToBytes(data);
        const holds = this.heldOutput.get(session_id);
        const position = { offset, epoch };
        this.noteStream(session_id, epoch);
        for (const hold of holds ?? []) hold.push({ data: chunk, position });
        if (cbs && cbs.size > 0) {
          for (const cb of cbs) cb(chunk, position);
        } else if (!holds) {
          // Buffer output for sessions whose subscriber hasn't registered yet
          // (e.g. pre-existing sessions created by agent setup).
          let buf = this.pendingOutput.get(session_id);
          if (!buf) {
            buf = [];
            this.pendingOutput.set(session_id, buf);
          }
          buf.push({ data: chunk, position });
          this.trimPendingOutput(buf);
        }
      }
    );

    if (gen !== this.initGeneration) {
      unlistenOutput();
      return;
    }
    this.unlistenOutput = unlistenOutput;

    const unlistenExit = await listen<TerminalExitEvent>(TAURI_EVENT.terminalExit, (event) => {
      const { session_id, exit_code } = event.payload;
      // Older emitters (an agent-proxied session) may omit the cause (#5696).
      const endCause = event.payload.end_cause ?? null;
      // And which stream ended (#6032): then it is taken as the current one.
      const epoch = event.payload.epoch ?? null;
      if (epoch !== null && epoch < (this.newestEpoch.get(session_id) ?? 0)) {
        frontendLog("disconnect", `ignored the exit of an older stream of ${session_id}`);
        return;
      }
      this.newestEpoch.delete(session_id);
      // The session is gone: drop any pre-subscribe output still buffered for it.
      // A session that exits before (or without) a subscriber ever attaching would
      // otherwise keep its buffered output alive forever (#2073). The scrollback a
      // reattaching tab needs is restored from the backend's cached buffer, not
      // from this live-tail buffer, so dropping it here loses nothing visible.
      this.pendingOutput.delete(session_id);
      const cbs = this.exitCallbacks.get(session_id);
      if (cbs && cbs.size > 0) {
        for (const sub of [...cbs]) {
          if (endsStream(sub, epoch)) sub.callback(exit_code, endCause);
        }
      } else {
        // Buffer the exit for sessions whose subscriber hasn't registered yet
        // (e.g. race between session death and tab reattach setup).
        this.pendingExit.set(session_id, { exitCode: exit_code, endCause, epoch });
      }
    });

    if (gen !== this.initGeneration) {
      // A generation mismatch means destroy() has run; it already unlistened
      // (and nulled) every listener this invocation had assigned to `this.*`.
      // Only the listener we just registered above is still live and untracked,
      // so unlisten that local one — never the nulled instance fields, which
      // would throw (or, after a fresh init(), tear down the new listener).
      unlistenExit();
      return;
    }
    this.unlistenExit = unlistenExit;
  }

  /**
   * Install (or, with `null`, remove) the single raw-output tap. See
   * {@link TerminalOutputDispatcher.outputTap}.
   */
  setOutputTap(tap: ((sessionId: string, encoded: string) => void) | null): void {
    this.outputTap = tap;
  }

  /**
   * Whether a terminal of this window shows `sessionId` (it subscribed to the
   * session's output). Session-scoped events are broadcast to every window;
   * this is how a window tells its own sessions from another window's (#7345).
   */
  showsSession(sessionId: string): boolean {
    return this.outputCallbacks.has(sessionId);
  }

  /** Subscribe to output events for a specific session. Returns an unsubscribe function. */
  subscribeOutput(sessionId: string, callback: TerminalOutputCallback): () => void {
    let cbs = this.outputCallbacks.get(sessionId);
    if (!cbs) {
      cbs = new Set();
      this.outputCallbacks.set(sessionId, cbs);
    }
    cbs.add(callback);
    // Flush any output that arrived before the subscriber registered
    const buffered = this.pendingOutput.get(sessionId);
    if (buffered) {
      this.pendingOutput.delete(sessionId);
      for (const { data, position } of buffered) {
        callback(data, position);
      }
    }
    return () => {
      const set = this.outputCallbacks.get(sessionId);
      if (set) {
        set.delete(callback);
        if (set.size === 0) this.outputCallbacks.delete(sessionId);
      }
    };
  }

  /**
   * Subscribe to exit events for a specific session. Returns an unsubscribe function.
   *
   * `streamEpoch` says which output stream of the session the subscriber shows
   * (#6032): the exit of an older one does not end it.
   */
  subscribeExit(
    sessionId: string,
    callback: TerminalExitCallback,
    streamEpoch?: () => number
  ): () => void {
    let cbs = this.exitCallbacks.get(sessionId);
    if (!cbs) {
      cbs = new Set();
      this.exitCallbacks.set(sessionId, cbs);
    }
    const sub: ExitSubscriber = { callback, streamEpoch };
    cbs.add(sub);
    // Fire any exit that arrived before this subscriber registered
    const pending = this.pendingExit.get(sessionId);
    if (pending && endsStream(sub, pending.epoch)) {
      this.pendingExit.delete(sessionId);
      callback(pending.exitCode, pending.endCause);
    }
    return () => {
      const set = this.exitCallbacks.get(sessionId);
      if (set) {
        set.delete(sub);
        if (set.size === 0) this.exitCallbacks.delete(sessionId);
      }
    };
  }

  /** A stream of `sessionId` showed output: an exit of an older one waiting here is stale. */
  private noteStream(sessionId: string, epoch: number): void {
    if (epoch <= (this.newestEpoch.get(sessionId) ?? 0)) return;
    this.newestEpoch.set(sessionId, epoch);
    const pending = this.pendingExit.get(sessionId);
    if (pending?.epoch != null && pending.epoch < epoch) this.pendingExit.delete(sessionId);
  }

  /** Discard any buffered exit for a session (call at the start of a fresh reattach to clear stale exits). */
  clearPendingExit(sessionId: string): void {
    this.pendingExit.delete(sessionId);
  }

  /**
   * Collect every byte a session outputs from now on, without the pre-subscribe
   * cap and also while other tabs show it, until the hold is drained (#5990).
   *
   * A tab that repaints a session holds it from before it reads the scrollback
   * until it subscribes. Output of that window is newer than the scrollback and
   * reaches the tab no other way. Output still waiting for a subscriber moves
   * into the hold.
   */
  holdOutput(sessionId: string): OutputHold {
    const hold: OutputChunk[] = this.pendingOutput.get(sessionId) ?? [];
    this.pendingOutput.delete(sessionId);
    const holds = this.heldOutput.get(sessionId) ?? new Set();
    this.heldOutput.set(sessionId, holds);
    holds.add(hold);
    const end = () => {
      holds.delete(hold);
      if (holds.size === 0 && this.heldOutput.get(sessionId) === holds) {
        this.heldOutput.delete(sessionId);
      }
      return hold.splice(0);
    };
    return {
      drain: end,
      release: () => {
        const chunks = end();
        // Nobody else has it: keep it for the next subscriber, within the cap.
        if (chunks.length === 0 || holds.size > 0 || this.outputCallbacks.has(sessionId)) return;
        const waiting = [...chunks, ...(this.pendingOutput.get(sessionId) ?? [])];
        this.trimPendingOutput(waiting);
        this.pendingOutput.set(sessionId, waiting);
      },
    };
  }

  /**
   * Bounds a session's pre-subscribe buffer to
   * {@link TerminalOutputDispatcher.MAX_PENDING_OUTPUT_BYTES}, dropping the
   * oldest chunks once the ceiling is exceeded. Always keeps at least the most
   * recent chunk, so a single oversized chunk is never discarded outright.
   */
  private trimPendingOutput(buf: OutputChunk[]): void {
    let total = 0;
    for (const chunk of buf) total += chunk.data.length;
    while (total > TerminalOutputDispatcher.MAX_PENDING_OUTPUT_BYTES && buf.length > 1) {
      total -= buf.shift()!.data.length;
    }
  }

  /** Tear down global listeners and clear all callbacks. */
  destroy(): void {
    this.initGeneration++;
    if (this.unlistenOutput) {
      this.unlistenOutput();
      this.unlistenOutput = null;
    }
    if (this.unlistenExit) {
      this.unlistenExit();
      this.unlistenExit = null;
    }
    this.outputCallbacks.clear();
    this.exitCallbacks.clear();
    this.pendingOutput.clear();
    this.heldOutput.clear();
    this.pendingExit.clear();
    this.newestEpoch.clear();
    this.initPromise = null;
  }
}

/** Singleton instance used by Terminal components. */
export const terminalDispatcher = new TerminalOutputDispatcher();

/**
 * Subscribe to agent setup progress events. The payload is the generated
 * `AgentSetupProgress` (camelCase `agentId` on the wire). `sessionId` names the
 * setup's terminal session on a step meant for that run's tab only (#5992).
 * `detail` is the whole payload: step number, upload bytes and failure kind
 * (#6647).
 */
export async function onAgentSetupProgress(
  callback: (
    agentId: string,
    step: string,
    message: string,
    sessionId: string | null,
    detail: AgentSetupProgress
  ) => void
): Promise<UnlistenFn> {
  return await listen<AgentSetupProgress>(TAURI_EVENT.agentSetupProgress, (event) => {
    const { agentId, step, message, sessionId } = event.payload;
    callback(agentId, step, message, sessionId, event.payload);
  });
}

/** A staged/available agent update, keyed to its originating agent. */
export interface AgentUpdateAvailable {
  agentId: string;
  currentVersion: string;
  availableVersion: string;
  staged: boolean;
}

/**
 * Subscribe to `agent.update_available` notifications forwarded by the backend
 * as `agent-update-available` Tauri events (#1352). Returns the unlisten handle.
 */
export async function onAgentUpdateAvailable(
  callback: (update: AgentUpdateAvailable) => void
): Promise<UnlistenFn> {
  return await listen<AgentUpdateAvailableEvent>(TAURI_EVENT.agentUpdateAvailable, (event) => {
    callback({
      agentId: event.payload.agent_id,
      currentVersion: event.payload.currentVersion,
      availableVersion: event.payload.availableVersion,
      staged: event.payload.staged,
    });
  });
}

/**
 * A coordinated update in progress on an agent, initiated by another host,
 * keyed to the agent whose connection is being cut over.
 */
export interface RemoteAgentUpdatePending {
  agentId: string;
  /** Version of the desktop that requested the update (`"unknown"` if unread). */
  requestedByVersion: string;
  /** How long the agent expects to be unavailable, for the restart progress. */
  estimatedRestartSecs: number;
}

/**
 * Subscribe to `remote-agent-update-pending` Tauri events (#1602): another host
 * is updating an agent. The backend has suspended the agent and is reconnecting
 * it (#4489); the frontend shows the waiting notice. Returns the unlisten handle.
 */
export async function onRemoteAgentUpdatePending(
  callback: (pending: RemoteAgentUpdatePending) => void
): Promise<UnlistenFn> {
  return await listen<RemoteAgentUpdatePendingEvent>(
    TAURI_EVENT.remoteAgentUpdatePending,
    (event) => {
      callback({
        agentId: event.payload.agent_id,
        requestedByVersion: event.payload.requestedByVersion,
        estimatedRestartSecs: event.payload.estimatedRestartSecs,
      });
    }
  );
}

/**
 * Subscribe to `agent-update-reconnect` Tauri events (#4489): how the backend's
 * reconnect after a coordinated agent update ended (reconnected, failed,
 * cancelled or superseded). Broadcast to every window. Returns the unlisten
 * handle.
 */
export async function onAgentUpdateReconnect(
  callback: (event: AgentUpdateReconnectEvent) => void
): Promise<UnlistenFn> {
  return await listen<AgentUpdateReconnectEvent>(TAURI_EVENT.agentUpdateReconnect, (event) => {
    callback(event.payload);
  });
}

/**
 * Subscribe to VS Code edit-complete events: how the upload of a remote file
 * edited in VS Code ended, and where a kept copy is (#7726).
 */
export async function onVscodeEditComplete(
  callback: (event: VscodeEditCompleteEvent) => void
): Promise<UnlistenFn> {
  return await listen<VscodeEditCompleteEvent>(TAURI_EVENT.vscodeEditComplete, (event) => {
    callback(event.payload);
  });
}

/**
 * Subscribe to external on-disk change events for watched local editor files
 * (#1620). The `watchId` identifies which editor instance registered the watch;
 * callers filter to their own id.
 */
export async function onLocalFileChanged(
  callback: (watchId: string, path: string) => void
): Promise<UnlistenFn> {
  return await listen<LocalFileChangedPayload>(TAURI_EVENT.localFileChanged, (event) => {
    callback(event.payload.watchId, event.payload.path);
  });
}

/**
 * Subscribe to external on-disk change events for a watched local directory
 * (#1626) — a direct child added / removed / renamed / modified. The `watchId`
 * identifies which file-browser instance registered the watch; callers filter
 * to their own id and refresh the listing.
 */
export async function onLocalDirChanged(
  callback: (watchId: string, path: string) => void
): Promise<UnlistenFn> {
  return await listen<LocalDirChangedPayload>(TAURI_EVENT.localDirChanged, (event) => {
    callback(event.payload.watchId, event.payload.path);
  });
}

/** Subscribe to real-time log entry events from the backend. */
export async function onLogEntry(callback: (entry: LogEntry) => void): Promise<UnlistenFn> {
  return await listen<LogEntry>(TAURI_EVENT.logEntry, (event) => {
    callback(event.payload);
  });
}

// --- Credential store events ---

/**
 * Subscribe to credential store locked events.
 *
 * The callback receives `auto`: `true` when the store auto-locked after
 * inactivity, `false` for a manual/mode-switch lock. This lets callers toast
 * only on auto-lock (#1144) without double-toasting the manual lock.
 */
export async function onCredentialStoreLocked(
  callback: (auto: boolean) => void
): Promise<UnlistenFn> {
  return await listen<{ auto?: boolean } | null>(TAURI_EVENT.credentialStoreLocked, (event) => {
    callback(event.payload?.auto ?? false);
  });
}

/** Subscribe to credential store unlocked events. */
export async function onCredentialStoreUnlocked(callback: () => void): Promise<UnlistenFn> {
  return await listen(TAURI_EVENT.credentialStoreUnlocked, () => {
    callback();
  });
}

/**
 * Subscribe to "recovery warnings are available" (#7336): a store was found
 * corrupt and recovered after startup, and `get_recovery_warnings` now returns
 * its warning. The event has no payload.
 */
export async function onRecoveryWarningsAvailable(callback: () => void): Promise<UnlistenFn> {
  return await listen(TAURI_EVENT.recoveryWarningsAvailable, () => {
    callback();
  });
}

/** Subscribe to credential store status change events. */
export async function onCredentialStoreStatusChanged(
  callback: (status: CredentialStoreStatusInfo) => void
): Promise<UnlistenFn> {
  return await listen<CredentialStoreStatusInfo>(
    TAURI_EVENT.credentialStoreStatusChanged,
    (event) => {
      callback(event.payload);
    }
  );
}

/**
 * Whose saved secret a locked store could not read (#9318): the credential
 * key's owner id (a connection id, an agent id, or a prefixed owner such as
 * `embedded-server:<id>:ftp`) and which kind of secret it was. Ids only.
 */
export interface UnlockNeededRequest {
  ownerId: string;
  secret: "password" | "passphrase";
}

/** The request an unlock-needed payload carries, or `null` when it names no owner. */
function unlockNeededRequest(payload: unknown): UnlockNeededRequest | null {
  if (typeof payload !== "object" || payload === null) return null;
  const { ownerId, secret } = payload as Record<string, unknown>;
  if (typeof ownerId !== "string" || !ownerId) return null;
  return { ownerId, secret: secret === "passphrase" ? "passphrase" : "password" };
}

/**
 * Subscribe to credential store unlock-needed events (fired when a credential
 * is requested while locked), with whose read it was when the event says.
 */
export async function onCredentialStoreUnlockNeeded(
  callback: (request: UnlockNeededRequest | null) => void
): Promise<UnlistenFn> {
  return await listen<unknown>(TAURI_EVENT.credentialStoreUnlockNeeded, (event) => {
    callback(unlockNeededRequest(event.payload));
  });
}

// --- Persistent session events ---

/** Parsed persistent session state change notification. */
export interface PersistentSessionStateChange {
  connectionId: string;
  sessionId: string | null;
  state: string;
  attachedTabCount: number;
  errorMessage: string | null;
}

/** Subscribe to persistent session state change events from the backend. */
export async function onPersistentSessionStateChanged(
  callback: (change: PersistentSessionStateChange) => void
): Promise<UnlistenFn> {
  return await listen<PersistentSessionStateEvent>(
    TAURI_EVENT.persistentSessionStateChanged,
    (event) => {
      callback({
        connectionId: event.payload.connection_id,
        sessionId: event.payload.session_id,
        state: event.payload.state,
        attachedTabCount: event.payload.attached_tab_count,
        errorMessage: event.payload.error_message,
      });
    }
  );
}

// --- Saved-connection id changes ---

/** Emitted by the backend after saved connections' ids changed (#3579). */
export const CONNECTION_IDS_CHANGED_EVENT = TAURI_EVENT.connectionIdsChanged;

/**
 * Subscribe to saved-connection id changes — a rename or move of a connection
 * or of a folder above it changes its path-based id (#3569). The changes of one
 * callback apply simultaneously (see `connectionIdRemapper`).
 */
export async function onConnectionIdsChanged(
  callback: (changes: ConnectionIdChange[]) => void
): Promise<UnlistenFn> {
  return await listen<ConnectionIdChange[]>(CONNECTION_IDS_CHANGED_EVENT, (event) => {
    callback(event.payload);
  });
}

// The `jump-host-hop-status` / `jump-host-probe-complete` payloads are
// generated from the Rust `HopStatusEvent` / `ProbeCompleteEvent` via ts-rs.
export type { HopStatusPayload, ProbeCompletePayload };

/** Live status of a single node during a connection-path probe (#962). */
export type HopProbeStatus = HopStatusPayload["status"];

/**
 * Subscribe to per-hop status updates emitted while probing a connection path
 * (the "Show Connection Path" popover). Each node fires `connecting` then a
 * resolved `connected` / `failed`, keyed by the probe's `probeId` (#962).
 */
export async function onJumpHostHopStatus(
  callback: (payload: HopStatusPayload) => void
): Promise<UnlistenFn> {
  return await listen<HopStatusPayload>(TAURI_EVENT.jumpHostHopStatus, (event) => {
    callback(event.payload);
  });
}

export type { ConnectProgressEvent };

/**
 * Subscribe to connect-stage updates (#5068): a direct connect reports each
 * stage it reaches (resolve, connect, host key, authenticate, shell / session,
 * open port), keyed by the attempt's `connectId` (`${tabId}:${retryCount}`).
 */
export async function onConnectProgress(
  callback: (payload: ConnectProgressEvent) => void
): Promise<UnlistenFn> {
  return await listen<ConnectProgressEvent>(TAURI_EVENT.connectProgress, (event) => {
    callback(event.payload);
  });
}

export type { InitialCommandHeldEvent };

/**
 * Subscribe to held initial commands (#5509): a session's initial command
 * waits for a prompt the shell has not announced (bracketed paste off), or no
 * longer does (`held: false`: sent, or the session closed).
 */
export async function onInitialCommandHeld(
  callback: (payload: InitialCommandHeldEvent) => void
): Promise<UnlistenFn> {
  return await listen<InitialCommandHeldEvent>(TAURI_EVENT.initialCommandHeld, (event) => {
    callback(event.payload);
  });
}

/**
 * Payload of `serial-advisory` (#7497): an agent reopened a serial session's
 * port in place, and whether ModemManager may take the reopened port's first
 * bytes (`null` when nothing may probe it). Twin of the Rust
 * `SerialAdvisoryEvent`.
 */
export interface SerialAdvisoryEvent {
  /** The desktop session hosting the agent session. */
  sessionId: string;
  advisory: SerialPortAdvisory | null;
}

/** Subscribe to `serial-advisory` (#7497). Returns the unlisten handle. */
export async function onSerialAdvisory(
  callback: (payload: SerialAdvisoryEvent) => void
): Promise<UnlistenFn> {
  return await listen<SerialAdvisoryEvent>(TAURI_EVENT.serialAdvisory, (event) => {
    callback(event.payload);
  });
}

/**
 * Payload of `auto-login-failure` (#8752): a telnet session's auto-login was
 * rejected or an expected prompt did not appear. The session stays open.
 * Twin of the Rust `AutoLoginFailureEvent`; it never carries the password.
 */
export interface AutoLoginFailureEvent {
  /** The session whose auto-login gave up. */
  sessionId: string;
  failure: AutoLoginFailure;
}

/** Subscribe to `auto-login-failure` (#8752). Returns the unlisten handle. */
export async function onAutoLoginFailure(
  callback: (payload: AutoLoginFailureEvent) => void
): Promise<UnlistenFn> {
  return await listen<AutoLoginFailureEvent>(TAURI_EVENT.autoLoginFailure, (event) => {
    callback(event.payload);
  });
}

export type { TerminalInputRefusedEvent };

/**
 * Subscribe to `terminal-input-refused` (#7345): an agent did not take input
 * typed into one of its sessions (it stopped taking input, or another desktop
 * took the session over). Broadcast to every window.
 */
export async function onTerminalInputRefused(
  callback: (payload: TerminalInputRefusedEvent) => void
): Promise<UnlistenFn> {
  return await listen<TerminalInputRefusedEvent>(TAURI_EVENT.terminalInputRefused, (event) => {
    callback(event.payload);
  });
}

/** Subscribe to the one-shot `jump-host-probe-complete` event for a probe (#962). */
export async function onJumpHostProbeComplete(
  callback: (payload: ProbeCompletePayload) => void
): Promise<UnlistenFn> {
  return await listen<ProbeCompletePayload>(TAURI_EVENT.jumpHostProbeComplete, (event) => {
    callback(event.payload);
  });
}

/**
 * Subscribe to per-transfer SFTP progress (#1245). Each in-flight transfer
 * emits `transferring` updates (with `transferred`/`total`; `total = 0` means
 * indeterminate) then one terminal `done` / `cancelled` / `error` event. The
 * backend folds the same stream into the shared `transfers` region (#2387), so
 * the client only toasts terminal phases from it. Returns the unlisten handle.
 */
export async function onTransferProgress(
  callback: (progress: TransferProgress) => void
): Promise<UnlistenFn> {
  return await listen<TransferProgress>(TAURI_EVENT.transferProgress, (event) => {
    callback(event.payload);
  });
}

/**
 * Subscribe to X server provisioning progress emitted during `x_server_ensure`
 * (download / launch / verify steps). `progress = -1` marks an indeterminate
 * step. Returns the unlisten handle (#1053).
 */
export async function onXServerProgress(
  callback: (progress: XServerProgress) => void
): Promise<UnlistenFn> {
  return await listen<XServerProgress>(TAURI_EVENT.xServerProgress, (event) => {
    callback(event.payload);
  });
}

/**
 * Subscribe to connect-time X server provisioning failures (#5079): an
 * X11-forwarding SSH connect could not get a usable local X server (e.g. a
 * Wayland session without XWayland). The payload is the typed
 * {@link XServerError}; the connect itself continues without forwarding.
 * Returns the unlisten handle.
 */
export async function onXServerConnectFailed(
  callback: (error: XServerError) => void
): Promise<UnlistenFn> {
  return await listen<XServerError>(TAURI_EVENT.xServerConnectFailed, (event) => {
    callback(event.payload);
  });
}

/**
 * Explicit spawn-kind discriminator (#1465), the Rust `SpawnKind` (snake_case
 * wire tokens). Pre-#1465 payloads omit it and are treated as `"auto"`.
 */
export type { SpawnKind } from "@/types/spawn";

/**
 * Payload of a `spawn-request` event (#1364), generated from the Rust
 * `SpawnRequest` via ts-rs (#3088). Every field is optional on the wire
 * (snake_case); an absent `kind` means `"auto"`.
 */
export type SpawnRequestPayload = SpawnRequest;

/**
 * Subscribe to `spawn-request` events (#1364/#1446). Each event is one external
 * spawn invocation the running instance should act on. Returns the unlisten
 * handle.
 */
export async function onSpawnRequest(
  callback: (payload: SpawnRequestPayload) => void
): Promise<UnlistenFn> {
  return await listen<SpawnRequestPayload>(TAURI_EVENT.spawnRequest, (event) => {
    callback(event.payload);
  });
}

/**
 * Subscribe to `spawn-picker-requested` events (#1366). Emitted instead of
 * `spawn-request` when an invocation asked for the interactive Session Picker
 * (`--pick`), so the target is chosen before anything is opened. The payload is
 * the same {@link SpawnRequestPayload}, carrying the request's `location`,
 * `entry_id` and `new_window` context into the picker. Returns the unlisten
 * handle.
 */
export async function onSpawnPickerRequested(
  callback: (payload: SpawnRequestPayload) => void
): Promise<UnlistenFn> {
  return await listen<SpawnRequestPayload>(TAURI_EVENT.spawnPickerRequested, (event) => {
    callback(event.payload);
  });
}

/**
 * Subscribe to connect-time X server download-consent prompts (#1116). Emitted
 * when opening an X11-forwarding SSH connection would need to download the X
 * dependency and the user has not consented yet; the connect pauses until the
 * frontend replies via `xServerConnectConsentReply` with the payload `id`.
 * Returns the unlisten handle.
 */
export async function onXServerConsentNeeded(
  callback: (request: XServerConsentRequest) => void
): Promise<UnlistenFn> {
  return await listen<XServerConsentRequest>(TAURI_EVENT.xServerConsentNeeded, (event) => {
    callback(event.payload);
  });
}
