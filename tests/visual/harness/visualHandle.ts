/**
 * What harness/boot.ts exposes on `window.__visual` for the Playwright specs.
 * A plain type module so every spec declares the same global.
 */

/** The app store's state: actions by name, plus plain fields. */
export type VisualStoreState = Record<string, (...args: unknown[]) => unknown>;

export interface VisualHandle {
  /** The app store (the same module instance the app uses). */
  store: { getState(): VisualStoreState; setState(partial: Record<string, unknown>): void };
  /** The plugin update-check store (#6901): seed its `indexOffers`. */
  pluginUpdates: { setState(partial: Record<string, unknown>): void };
  /**
   * What startup did with the tabs from last time (#8573): seed its `outcome`
   * to show the crash notice's tabs line for a restore mode.
   */
  startupRestore: { setState(partial: Record<string, unknown>): void };
  /** Emit a backend event to the app's mocked listeners (terminal output, #4949). */
  emit(event: string, payload: unknown): Promise<void>;
  /**
   * End terminal tab `tabId`'s session as the backend does (#9140): emit
   * `terminal-exit` for the session the tab is bound to, with the exit code
   * (`null`, the default, for a dropped link) and the end cause (`"io_error"`,
   * `"remote_closed"`, …). The terminal drops its session, so its input pauses
   * and its cursor hides (#9117). Rejects when the tab has no session yet.
   */
  endSession(
    tabId: string,
    exit?: { code?: number | null; endCause?: string | null }
  ): Promise<void>;
  /** Apply a theme setting (`"dark"`, `"light"`, …) without a settings round trip. */
  applyTheme(setting: string): void;
  /**
   * Seed the serial devices seen earlier in this session (#6932), on an
   * agent's host when `host` names the agent (#6956).
   */
  rememberSerialDevices(
    ports: {
      path: string;
      description?: string;
      vendorId?: string;
      productId?: string;
      serialNumber?: string;
    }[],
    host?: string
  ): void;
  /**
   * Write the debounced writes that wait (the layout write a sidebar switch
   * starts, 300 ms later) now, and wait until they are done.
   */
  flushWrites(): Promise<void>;
  /**
   * Replace the `session-lifecycle` region's records, by tab id, and push them
   * to the page (#7931): how a spec shows a drop, a reconnect, an exit or a
   * take-over the backend would fold.
   */
  setSessions(sessions: Record<string, unknown>): void;
  /**
   * Replace the `system-monitors` region's view (`{ monitors, statsCache,
   * history? }`) and push it to the page (#8334): how a spec shows a monitor
   * stale, reconnecting, offline, unavailable or failed to start.
   */
  setMonitors(view: unknown): void;
  /**
   * Replace the `transfers` region's rows, by transfer id, and push them to
   * the page (#9176): how a spec shows transfers of a session it opened.
   */
  setTransfers(queue: Record<string, unknown>): void;
  /**
   * Mark a list's row as just saved from its editor (#8029): `list` is a
   * `SavedRowList`, `id` the row's saved-row key.
   */
  markRowSaved(list: string, id: string): void;
  /**
   * Mark `link` as the one under the pointer in terminal tab `tabId` (#8978):
   * the terminal menu then adds its link rows (Open file, Reveal in file
   * browser, Copy path for a file path).
   */
  hoverTerminalLink(
    tabId: string,
    link: { uri: string; text: string; file?: { path: string; kind?: "file" | "dir" } }
  ): void;
}
