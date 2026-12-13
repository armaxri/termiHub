import { create } from "zustand";
import { getSerialAdvisory } from "@/services/api";
import { onSerialAdvisory, type SerialAdvisoryEvent } from "@/services/events";
import { errorMessage } from "@/utils/errorMessage";
import { fireAndForget, frontendLog } from "@/utils/frontendLog";
import { connectionConfigFields } from "@/utils/connectionConfigFields";
import { forgetWithSession } from "./departedState";
import type { SerialPortAdvisory } from "@/types/generated/SerialPortAdvisory";
import type { ConnectionConfig } from "@/types/terminal";

interface SerialAdvisoryStore {
  /** Advisories by session id; a session absent here has not been answered yet. */
  bySession: Record<string, SerialPortAdvisory | null>;
  /** Ports whose note was dismissed, by {@link dismissKey}. */
  dismissed: Record<string, true>;
}

/**
 * ModemManager advisories of serial sessions (#7497): ModemManager may take
 * the first bytes after a port (re)opens. Asked of the backend once per
 * session; an agent's in-place reopen updates it through the
 * `serial-advisory` event. Runtime-only and outside the app store: a display
 * feed for the tab's note. Dismissing the note hides it for that port on that
 * host for the rest of the app run, so a reconnect does not bring it back.
 */
const useSerialAdvisoryStore = create<SerialAdvisoryStore>(() => ({
  bySession: {},
  dismissed: {},
}));

/** Sessions asked (or being asked) already, so a remount never asks twice. */
const asked = new Set<string>();

/**
 * The host a tab's serial port is on: `local` for a direct serial tab, the
 * agent id for an agent-hosted one, `null` for any other tab.
 */
export function serialAdvisoryHost(config: ConnectionConfig | null | undefined): string | null {
  if (config?.type === "serial") return "local";
  const fields = connectionConfigFields(config);
  if (config?.type === "remote-session" && fields.sessionType === "serial") {
    return typeof fields.agentId === "string" ? fields.agentId : "agent";
  }
  return null;
}

/** The key a dismissal is kept under: one port on one host. */
function dismissKey(host: string, port: string): string {
  return `${host}\u0000${port}`;
}

/** Ask the backend for `sessionId`'s advisory once; a failed ask shows nothing. */
export function requestSerialAdvisory(sessionId: string): void {
  if (asked.has(sessionId)) return;
  asked.add(sessionId);
  void ensureSerialAdvisorySubscribed();
  fireAndForget(
    getSerialAdvisory(sessionId).then((advisory) => {
      // Answered after the session left the window, or after a reopen
      // already said what holds now: keep that.
      if (!asked.has(sessionId)) return;
      useSerialAdvisoryStore.setState((s) =>
        sessionId in s.bySession ? s : { bySession: { ...s.bySession, [sessionId]: advisory } }
      );
    }),
    "ask the serial session's ModemManager advisory"
  );
}

/** Record the advisory an agent's in-place reopen reported (#7497). */
export function recordSerialAdvisory({ sessionId, advisory }: SerialAdvisoryEvent): void {
  asked.add(sessionId);
  useSerialAdvisoryStore.setState((s) => ({
    bySession: { ...s.bySession, [sessionId]: advisory },
  }));
}

/** Hide the note for `port` on `host` for the rest of the app run. */
export function dismissSerialAdvisory(host: string, port: string): void {
  useSerialAdvisoryStore.setState((s) => ({
    dismissed: { ...s.dismissed, [dismissKey(host, port)]: true },
  }));
}

/** `sessionId`'s advisory while its note should show, else `null`. */
export function useSerialAdvisory(
  sessionId: string | null | undefined,
  host: string | null
): SerialPortAdvisory | null {
  return useSerialAdvisoryStore((s) => {
    const advisory = sessionId && host ? (s.bySession[sessionId] ?? null) : null;
    if (!advisory || !host) return null;
    return s.dismissed[dismissKey(host, advisory.port)] ? null : advisory;
  });
}

/** Forget `sessionId`'s advisory: no tab shows the session any more. */
function forgetSerialAdvisory(sessionId: string): void {
  asked.delete(sessionId);
  useSerialAdvisoryStore.setState((s) => {
    if (!(sessionId in s.bySession)) return s;
    const bySession = { ...s.bySession };
    delete bySession[sessionId];
    return { bySession };
  });
}

forgetWithSession(forgetSerialAdvisory);

let subscribed: Promise<void> | null = null;

/** Subscribe to `serial-advisory` once for the app's lifetime (idempotent). */
export function ensureSerialAdvisorySubscribed(): Promise<void> {
  if (!subscribed) {
    const failed = (err: unknown) => {
      subscribed = null;
      frontendLog("serial_advisory", `subscribe failed: ${errorMessage(err)}`);
    };
    try {
      subscribed = onSerialAdvisory(recordSerialAdvisory).then(() => undefined, failed);
    } catch (err) {
      // A non-Tauri environment can throw synchronously; never propagate.
      failed(err);
      return Promise.resolve();
    }
  }
  return subscribed;
}

/** Forget every advisory and dismissal; for tests. */
export function resetSerialAdvisories(): void {
  asked.clear();
  useSerialAdvisoryStore.setState({ bySession: {}, dismissed: {} });
}
