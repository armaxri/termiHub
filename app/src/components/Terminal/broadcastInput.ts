/**
 * Broadcast fan-out of a source terminal's input (#1955, #7760).
 *
 * xterm's `onData` carries both the user's keystrokes and what the terminal
 * sends by itself: replies to queries (cursor position, device attributes,
 * colours, XTVERSION, DECRQSS) and focus reports. Only the keystrokes are
 * broadcast. A reply answers the source's own program, so it goes to the
 * source session alone; each target's terminal answers its own programs.
 */

/** One broadcast target: a tab and its live session, if it has one. */
export interface BroadcastTarget {
  tabId: string;
  sessionId: string | null | undefined;
}

/** Where the fan-out sends input and shows local echo. */
export interface BroadcastSinks {
  send: (sessionId: string, data: string, label: string) => void;
  echo: (tabId: string, data: string) => void;
}

/**
 * Send `data` from the broadcast source. User input goes to every connected
 * target (the source is one of them) and is echoed there; the terminal's own
 * replies go to `sourceSessionId` only.
 */
export function fanOutBroadcastInput(
  data: string,
  fromUser: boolean,
  sourceSessionId: string | null,
  targets: readonly BroadcastTarget[],
  sinks: BroadcastSinks
): void {
  if (!fromUser) {
    if (sourceSessionId) sinks.send(sourceSessionId, data, "terminal reply");
    return;
  }
  for (const { tabId, sessionId } of targets) {
    if (!sessionId) continue;
    sinks.send(sessionId, data, "broadcast input");
    // Each serial target with local echo shows what it was sent (#7110).
    sinks.echo(tabId, data);
  }
}

// One escape sequence at the current position (sticky). Strings end at ST or BEL.
// eslint-disable-next-line no-control-regex -- matching escape bytes is the intent
const CSI = /\x1b\[([\x30-\x3f]*)([\x20-\x2f]*)([\x40-\x7e])/y;
// eslint-disable-next-line no-control-regex -- matching escape bytes is the intent
const STRING = /\x1b([P\]])([^\x07\x1b]*)(?:\x07|\x1b\\)/y;

/**
 * Whether `data` is nothing but terminal replies and focus reports — the
 * fallback when xterm's private user-input event is unavailable
 * (`UserInputTracker.known === false`). Mirrors the Rust
 * `is_terminal_reply`, plus focus reports, DSR status and cursor position
 * reports. A report of row 1, column 2–16 is left to the user: xterm sends
 * modified F3 (Shift+F3 = `CSI 1 ; 2 R`) in the same shape.
 */
export function looksLikeTerminalReply(data: string): boolean {
  let i = 0;
  while (i < data.length) {
    const end = replyEnd(data, i);
    if (end === null) return false;
    i = end;
  }
  return data.length > 0;
}

/** The end of the reply starting at `i`, or null when there is none. */
function replyEnd(data: string, i: number): number | null {
  CSI.lastIndex = i;
  const csi = CSI.exec(data);
  if (csi) return isCsiReply(csi[1], csi[2], csi[3]) ? CSI.lastIndex : null;
  STRING.lastIndex = i;
  const str = STRING.exec(data);
  if (str) return isStringReply(str[1], str[2]) ? STRING.lastIndex : null;
  return null;
}

function isCsiReply(params: string, intermediate: string, final: string): boolean {
  const prefix = params.startsWith("?") || params.startsWith(">") ? params.charAt(0) : "";
  const rest = params.slice(prefix.length);
  if (!/^[\d;]*$/.test(rest)) return false;
  if (intermediate === "$") return final === "y" && rest !== "";
  if (intermediate !== "") return false;
  switch (final) {
    case "c":
      return prefix === "?" || prefix === ">";
    case "u":
      return prefix === "?";
    case "I":
    case "O":
      return params === "";
    case "n":
      return params === "0" || params === "3";
    case "R":
      return isCursorPositionReport(prefix, rest);
    default:
      return false;
  }
}

function isCursorPositionReport(prefix: string, rest: string): boolean {
  if (prefix === ">") return false;
  const m = /^(\d+);(\d+)$/.exec(rest);
  if (!m) return false;
  const [row, col] = [Number(m[1]), Number(m[2])];
  return !(prefix === "" && row === 1 && col >= 2 && col <= 16);
}

function isStringReply(kind: string, body: string): boolean {
  if (kind === "P") {
    return ["1$r", "0$r", ">|", "1+r"].some((p) => body.startsWith(p)) || body === "0+r";
  }
  return /^(4;\d+|1[012]);rgb:/.test(body);
}
