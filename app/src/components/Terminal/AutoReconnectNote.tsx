import { useCallback } from "react";
import { Button } from "@/components/ui";
import { isAutoReconnectOffTabId, savedConnectionIdForTabId, useAppStore } from "@/store/appStore";
import { t, tf } from "@/i18n/catalog";
import { clock } from "@/utils/clock";
import "./AutoReconnectNote.css";

/** The connection editor's Auto-reconnect switch. */
const AUTO_RECONNECT_FIELD = "autoReconnect";

/** Props for {@link AutoReconnectNote}. */
export interface AutoReconnectNoteProps {
  /**
   * The tab whose connection the note is about; without one only the
   * gave-up line can show.
   */
  tabId?: string;
  /**
   * Whether a lost link ended the session. Only then can an Auto-reconnect
   * switch that is off explain why nothing retried: a session the user or the
   * server ended is never retried anyway.
   */
  linkDrop: boolean;
  /** Whether the connection is telnet, whose note says it starts with the switch off. */
  telnet?: boolean;
  /**
   * How many attempts the reconnect loop made before it gave up (#9544), when
   * it spent its budget; `undefined` when no loop gave up.
   */
  gaveUpAttempts?: number;
  /** Test id prefix: `<prefix>-auto-reconnect-off`, `-turn-on-auto-reconnect`, `-reconnect-gave-up`. */
  testIdPrefix: string;
}

/** The note's text when the Auto-reconnect switch is off (#5831, #7545). */
function autoReconnectOffText(telnet: boolean, linked: boolean): string {
  if (linked) return t(telnet ? "drop.autoReconnectOffTelnetShort" : "drop.autoReconnectOffShort");
  return t(telnet ? "drop.autoReconnectOffTelnet" : "drop.autoReconnectOff");
}

/** The one line that says the reconnect loop spent its budget (#9544). */
export function reconnectGaveUpText(attempts: number): string {
  return attempts === 1
    ? t("drop.reconnectGaveUpOnce")
    : tf("drop.reconnectGaveUp", { count: attempts });
}

/**
 * Why a dropped session is not retrying, shared by the terminal's "Session
 * ended" strip and the remote desktop's ended state (#9544: same look, same
 * implementation). It says either that Auto-reconnect is off for the
 * connection, with a **Turn on auto-reconnect** link to the saved
 * connection's switch (#5831, #7545), or that termiHub tried N times and
 * stopped. Renders nothing when neither applies.
 */
export function AutoReconnectNote({
  tabId,
  linkDrop,
  telnet = false,
  gaveUpAttempts,
  testIdPrefix,
}: AutoReconnectNoteProps) {
  const openConnectionEditorTab = useAppStore((s) => s.openConnectionEditorTab);
  const gaveUp = gaveUpAttempts !== undefined && gaveUpAttempts > 0;
  const off = !gaveUp && linkDrop && tabId !== undefined && isAutoReconnectOffTabId(tabId);
  // With a saved connection the note links straight to its switch; without
  // one there is no editor to open, so the note says where the setting lives.
  const savedConnectionId = off && tabId ? savedConnectionIdForTabId(tabId) : undefined;

  const handleTurnOn = useCallback(() => {
    if (!savedConnectionId) return;
    openConnectionEditorTab(savedConnectionId, undefined, {
      field: AUTO_RECONNECT_FIELD,
      nonce: clock.now(),
    });
  }, [savedConnectionId, openConnectionEditorTab]);

  if (gaveUp) {
    return (
      <p className="auto-reconnect-note" data-testid={`${testIdPrefix}-reconnect-gave-up`}>
        {reconnectGaveUpText(gaveUpAttempts)}
      </p>
    );
  }
  if (!off) return null;
  return (
    <p className="auto-reconnect-note" data-testid={`${testIdPrefix}-auto-reconnect-off`}>
      {autoReconnectOffText(telnet, Boolean(savedConnectionId))}
      {savedConnectionId && (
        <>
          {" "}
          <Button
            variant="link"
            size="xs"
            className="auto-reconnect-note__link"
            onClick={handleTurnOn}
            data-testid={`${testIdPrefix}-turn-on-auto-reconnect`}
          >
            {t("drop.turnOnAutoReconnect")}
          </Button>
        </>
      )}
    </p>
  );
}
