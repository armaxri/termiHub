import { useCallback, useEffect, useRef } from "react";
import { readText } from "@tauri-apps/plugin-clipboard-manager";
import type { ClipboardSendOutcome } from "@/hooks/useRemoteDesktopSession";
import { frontendLog } from "@/utils/frontendLog";
import { errorMessage } from "@/utils/errorMessage";

/**
 * The largest local clipboard text pushed to the remote, in UTF-8 bytes —
 * the same cap the backend applies to remote → local pushes
 * (`MAX_PUSHED_CLIPBOARD_TEXT_BYTES`, #4836).
 */
export const MAX_LOCAL_CLIPBOARD_PUSH_BYTES = 1024 * 1024;

export interface LocalClipboardSyncOptions {
  /** The session the text goes to; a new session forgets what was synced. */
  sessionId: string | null;
  /**
   * Whether the local clipboard may be read and pushed: Clipboard Sync on, a
   * live session this window controls, not view-only. While `false` the
   * local clipboard is never read.
   */
  enabled: boolean;
  /** The latest remote clipboard text this window saw, already local (#6927). */
  remoteClipboard: string | null;
  /** Send text to the remote, resolving to the real outcome. */
  send: (text: string) => Promise<ClipboardSendOutcome>;
}

/**
 * Local → remote half of "Clipboard sync" (#6927): returns a callback the tab
 * runs when the remote-desktop canvas takes focus. It reads the local
 * clipboard text and pushes it to the remote when it changed since the last
 * text exchanged either way, so Ctrl+V on the remote pastes what was copied
 * here. A remote copy (which the backend already wrote to the local
 * clipboard) counts as exchanged, so it is never bounced back.
 */
export function useLocalClipboardSync({
  sessionId,
  enabled,
  remoteClipboard,
  send,
}: LocalClipboardSyncOptions): () => void {
  // The text last known to be on both clipboards, per session.
  const syncedRef = useRef<{ sessionId: string | null; text: string | null }>({
    sessionId,
    text: null,
  });
  const inFlightRef = useRef(false);
  const enabledRef = useRef(enabled);
  const sendRef = useRef(send);
  const sessionRef = useRef(sessionId);
  useEffect(() => {
    enabledRef.current = enabled;
    sendRef.current = send;
    sessionRef.current = sessionId;
  }, [enabled, send, sessionId]);

  if (syncedRef.current.sessionId !== sessionId) {
    syncedRef.current = { sessionId, text: null };
  }

  useEffect(() => {
    if (remoteClipboard !== null && syncedRef.current.sessionId === sessionId) {
      syncedRef.current.text = remoteClipboard;
    }
  }, [remoteClipboard, sessionId]);

  return useCallback(() => {
    if (!enabledRef.current || inFlightRef.current) return;
    const forSession = sessionRef.current;
    if (!forSession) return;
    inFlightRef.current = true;
    void (async () => {
      try {
        let text: string;
        try {
          text = await readText();
        } catch (err) {
          // Empty or non-text local clipboard: nothing to share.
          frontendLog("remote_desktop", `local clipboard not readable: ${errorMessage(err)}`);
          return;
        }
        if (!text || !enabledRef.current || sessionRef.current !== forSession) return;
        if (text === syncedRef.current.text) return;
        if (new TextEncoder().encode(text).length > MAX_LOCAL_CLIPBOARD_PUSH_BYTES) {
          frontendLog("remote_desktop", "local clipboard text over the push cap; not sent");
          return;
        }
        const outcome = await sendRef.current(text);
        if (outcome.sent) {
          if (syncedRef.current.sessionId === forSession) syncedRef.current.text = text;
        } else {
          frontendLog("remote_desktop", `local clipboard not sent: ${outcome.reason}`);
        }
      } finally {
        inFlightRef.current = false;
      }
    })();
  }, []);
}
