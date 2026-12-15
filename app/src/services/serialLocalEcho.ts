/**
 * Local echo for serial tabs (#7110).
 *
 * Many serial devices do not send back what they receive (AT-command modems,
 * bootloaders, microcontroller command parsers), so typing into them shows
 * nothing. With local echo on, the terminal writes what the user types or
 * pastes to its own screen as it is sent. It is applied client-side: the
 * backend never sees the flag.
 *
 * The connection's `localEcho` setting (off by default) seeds the tab's
 * switch (`tabLocalEcho`) when its terminal connects; the serial menu's
 * "Local echo" row flips it for that tab. Echo is
 * attached to the send itself — the typed-input and paste paths call
 * {@link echoLocalInput} once per send — so a paste echoes exactly once.
 */
import { useAppStore } from "@/store/appStore";
import { readConfigBoolean, readConfigString } from "@/utils/connectionConfigFields";
import type { ConnectionConfig } from "@/types/terminal";

/** Settings key of the serial "Local echo" switch (`LOCAL_ECHO_KEY` in core). */
export const LOCAL_ECHO_KEY = "localEcho";

/** Whether a connection config is a serial one, direct or agent-hosted. */
export function isSerialConfig(config: ConnectionConfig | null | undefined): boolean {
  if (!config) return false;
  if (config.type === "serial") return true;
  return config.type === "remote-session" && readConfigString(config, "sessionType") === "serial";
}

/**
 * The local echo a serial connection starts with: its saved `localEcho`, off
 * when unset. Non-serial connections never echo locally. An agent-hosted tab
 * carries its definition's settings in its own config, so one read covers
 * both kinds.
 */
export function configuredLocalEcho(config: ConnectionConfig | null | undefined): boolean {
  return isSerialConfig(config) && readConfigBoolean(config, LOCAL_ECHO_KEY) === true;
}

/** Whether local echo is on for a tab now. */
export function isLocalEchoOn(tabId: string): boolean {
  return useAppStore.getState().tabLocalEcho[tabId] === true;
}

/** {@link isLocalEchoOn} as a subscription, for a menu row. */
export function useLocalEcho(tabId: string): boolean {
  return useAppStore((s) => s.tabLocalEcho[tabId] === true);
}

/**
 * Start a serial tab's local echo from its connection's setting, unless the
 * tab already has one — a reconnect keeps what the serial menu switched.
 */
export function seedLocalEcho(tabId: string, config: ConnectionConfig | null | undefined): void {
  if (!isSerialConfig(config)) return;
  if (useAppStore.getState().tabLocalEcho[tabId] !== undefined) return;
  useAppStore.getState().setTabLocalEcho(tabId, configuredLocalEcho(config));
}

/** Flip a tab's local echo from what it shows now. */
export function toggleLocalEcho(tabId: string): void {
  useAppStore.getState().setTabLocalEcho(tabId, !isLocalEchoOn(tabId));
}

/**
 * The text to write to the screen for input that was sent. Line ends become
 * CR LF so the cursor moves to a new line (a CR LF pair, from a paste, stays
 * one line end); Backspace and DEL rub the last character out; tab passes.
 * Escape sequences (arrow and function keys, bracketed-paste markers, focus
 * reports) and other control characters are not echoed: they are keys, not
 * text, and would move or recolour the cursor.
 */
export function localEchoText(data: string): string {
  let out = "";
  let i = 0;
  while (i < data.length) {
    const ch = data[i];
    if (ch === "\x1b") {
      i = skipEscape(data, i);
      continue;
    }
    if (ch === "\r") {
      out += "\r\n";
      i += data[i + 1] === "\n" ? 2 : 1;
      continue;
    }
    if (ch === "\n") {
      out += "\r\n";
    } else if (ch === "\x7f" || ch === "\b") {
      out += "\b \b";
    } else if (ch === "\t" || ch >= " ") {
      out += ch;
    }
    i += 1;
  }
  return out;
}

/** The index after the escape sequence starting at `start` (an ESC). */
function skipEscape(data: string, start: number): number {
  const next = data[start + 1];
  if (next === "[") {
    // CSI: parameters and intermediates, then one final byte in @..~.
    let i = start + 2;
    while (i < data.length && !(data[i] >= "@" && data[i] <= "~")) i += 1;
    return Math.min(i + 1, data.length);
  }
  if (next === "O") return Math.min(start + 3, data.length); // SS3: ESC O x
  if (next === undefined) return start + 1;
  return start + 2; // Alt+key: ESC followed by the key
}

/** Writes text to a serial tab's screen. */
type EchoWriter = (text: string) => void;

const targets = new Map<string, EchoWriter>();

/**
 * Let a serial tab's terminal show echoed input. Returns the unregister
 * function, for the terminal's teardown.
 */
export function registerLocalEchoTarget(tabId: string, write: EchoWriter): () => void {
  targets.set(tabId, write);
  return () => {
    if (targets.get(tabId) === write) targets.delete(tabId);
  };
}

/**
 * Echo input sent to a tab's session on that tab's screen, when local echo is
 * on for it. Call once per send, with the text as sent.
 */
export function echoLocalInput(tabId: string, data: string): void {
  const write = targets.get(tabId);
  if (!write || !isLocalEchoOn(tabId)) return;
  const text = localEchoText(data);
  if (text) write(text);
}

/** Forget every echo target (tests). */
export function resetLocalEchoTargets(): void {
  targets.clear();
}
