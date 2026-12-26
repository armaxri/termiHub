/**
 * Pure routing for a terminal's keystrokes and shell-reported cwd.
 *
 * Extracted from the Terminal mount effect (#4350) so that the decision of
 * which keys reach the PTY, and how OSC 7 / OSC 9;9 working-directory reports
 * are parsed, is unit-testable outside the effect closure.
 */
import { COMMAND_MARK_ACTIONS } from "@/services/commandMarks";
import {
  getActionScope,
  isAppShortcut,
  isChordPending,
  isShellReservedKey,
  processKeyEvent,
} from "@/services/keybindings";

/** State and side effects the key router needs from its terminal. */
export interface TerminalKeyRoutingContext {
  /** Whether the tab currently has a live backend session. */
  hasSession: boolean;
  /** Whether the tab is in view mode (session ended, scrollback kept). */
  isViewMode: boolean;
  /** Settings → Keyboard Shortcuts → pass shell-reserved keys to the terminal. */
  passthroughEnabled: boolean;
  /** Whether the shell has emitted OSC 133 prompt marks. Only read when needed. */
  hasCommandMarks: () => boolean;
  /**
   * Whether the view-mode banner is up (#7439): the session ended, so the
   * banner says "Press Enter to reconnect." / "Press Enter to restart.". Only
   * read for Enter in view mode without a session. It is down while the
   * reconnect Enter started is still under way.
   */
  isViewModeBannerUp?: () => boolean;
  /**
   * Whether the session-end strip is up (#5955): the session ended and the
   * strip offers Restart / Reconnect. Only read for Enter without a session.
   */
  isSessionEndStripUp?: () => boolean;
  /**
   * Run the primary action of the session-end strip or the view-mode banner
   * (Restart / Reconnect), as their button does.
   */
  runSessionEndAction?: () => void;
  /**
   * Whether the "Session lost" strip is up (#9117): the live session could not
   * be recovered and the strip says "Press Enter to start a new shell.".
   */
  isSessionLostUp?: () => boolean;
  /** Start a new shell in the tab, as the "Session lost" strip's button does. */
  startNewShell?: () => void;
  /** Copy the terminal selection to the clipboard. */
  copySelection: () => void;
  /** Paste the clipboard into the terminal. */
  paste: () => void;
  /** Select the whole terminal buffer. */
  selectAll: () => void;
}

/**
 * Decides whether a key event reaches the PTY. Returns `true` to let xterm
 * process the key, `false` to swallow it. Intended as the body of
 * `xterm.attachCustomKeyEventHandler`.
 *
 * The order of checks is load-bearing: shell-reserved passthrough runs before
 * shortcut matching so Ctrl-sequences the shell needs are never swallowed, and
 * paste calls `preventDefault` so the browser's native paste does not send the
 * clipboard a second time.
 */
export function routeTerminalKeyEvent(e: KeyboardEvent, ctx: TerminalKeyRoutingContext): boolean {
  if (e.type !== "keydown") return true;

  // "Session lost" says "Press Enter to start a new shell." (#9117): Enter
  // runs its button's action. The lost session takes no input, whether or not
  // the terminal still holds its id.
  if (e.key === "Enter" && ctx.isSessionLostUp?.()) {
    ctx.startNewShell?.();
    return false;
  }

  // In view mode the session is dead and the banner says "Press Enter to
  // reconnect / restart" (#7439): Enter runs that action, as the banner's button
  // does, with no confirmation in between. While no banner is up (the reconnect
  // is under way) Enter does nothing: it must neither start a second reconnect
  // nor reach a terminal with no session behind it.
  if (e.key === "Enter" && !ctx.hasSession && ctx.isViewMode) {
    if (ctx.isViewModeBannerUp?.()) ctx.runSessionEndAction?.();
    return false;
  }

  // The session-end strip says "Press Enter to restart / reconnect" (#5955):
  // Enter in the dead terminal runs its action, as the focused button does.
  if (e.key === "Enter" && !ctx.hasSession && ctx.isSessionEndStripUp?.()) {
    ctx.runSessionEndAction?.();
    return false;
  }

  // Pass-through: keys reserved by the shell/tmux/vim/SSH-to-remote bypass
  // shortcut matching entirely so they reach the PTY untouched. Users can
  // turn this off in Settings → Keyboard Shortcuts.
  if (ctx.passthroughEnabled && isShellReservedKey(e)) {
    return true;
  }

  // If a chord is pending, block the key from xterm
  if (isChordPending()) {
    return false;
  }

  const action = processKeyEvent(e);
  if (action === "chord-pending") {
    return false;
  }
  if (action === "copy") {
    // The terminal copies the selection itself, so the key is consumed here.
    // Left to the webview, Ctrl+Shift+C is WebView2's "inspect element"
    // accelerator: in a build with DevTools (debug, the system-test app) it
    // opened DevTools in inspect mode, which swallows every pointer event the
    // page should get until the next click (#4993).
    e.preventDefault();
    ctx.copySelection();
    return false;
  }
  if (action === "paste") {
    // Prevent the browser's default Cmd+V / Ctrl+Shift+V action so
    // that no native paste event fires on xterm's internal textarea.
    // Without this, the clipboard text is sent twice: once by our
    // pasteToTerminal() and once by xterm's internal paste handler.
    e.preventDefault();
    ctx.paste();
    return false;
  }
  if (action === "select-all") {
    ctx.selectAll();
    return false;
  }

  // Prompt-navigation / command-output shortcuts only mean something when
  // the shell emits OSC 133 marks. Without them, let the key reach the
  // shell exactly as before (#3415) — the global handler's run is a no-op.
  if (action && COMMAND_MARK_ACTIONS.has(action) && !ctx.hasCommandMarks()) {
    return true;
  }

  // Terminal-yielding actions (F6 / Shift+F6 region cycling, #4773) leave the
  // key to the running program; the global handler skips them here too.
  if (action && getActionScope(action) === "yields-to-terminal") {
    return true;
  }

  // Block any other app shortcut from reaching xterm
  if (isAppShortcut(e)) {
    return false;
  }

  return true;
}

/**
 * Parses an OSC 7 payload (POSIX shells: zsh, bash, WSL, SSH) into a cwd.
 *
 * The payload is a `file://` URI, e.g. `file:///home/user/foo` or
 * `file:///C:/foo`. Percent-escapes are decoded and a Windows drive path
 * (`/C:/foo`, e.g. from WSL forwarding) loses its leading slash. Returns
 * `null` for malformed input or a non-`file:` URI. The payload comes from the
 * remote host, so anything unexpected is ignored rather than thrown.
 */
export function parseOsc7Cwd(data: string): string | null {
  try {
    const url = new URL(data);
    if (url.protocol !== "file:") return null;
    let pathname = decodeURIComponent(url.pathname);
    if (/^\/[A-Za-z]:\//.test(pathname)) {
      pathname = pathname.slice(1);
    }
    return pathname;
  } catch {
    return null;
  }
}

/**
 * Parses an OSC 9 payload into a cwd when it is the Windows Terminal
 * `9;<path>` form (PowerShell, cmd.exe), e.g. `9;C:\Users\foo`. The path is
 * used verbatim — no URL decoding or slash conversion. Returns `null` for any
 * other OSC 9 sub-command or an empty path.
 */
export function parseOsc9Cwd(data: string): string | null {
  if (!data.startsWith("9;")) return null;
  const path = data.slice(2);
  return path ? path : null;
}
