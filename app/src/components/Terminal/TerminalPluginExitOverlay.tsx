import { useCallback } from "react";
import { Power, RotateCcw } from "lucide-react";
import { useAppStore } from "@/store/appStore";
import { getComposedLayout } from "@/store/layoutHelpers";
import type { PluginSessionExit } from "@/store/sessionBridge";
import { usePluginSandbox } from "@/store/usePluginSandbox";
import { findLeafByTab } from "@/utils/panelTree";
import { Button, Disclosure, PANE_NOTICE_ICON_SIZE } from "@/components/ui";
import { TerminalPaneNotice } from "./TerminalPaneNotice";
import { pluginExitHeading, pluginExitReason } from "./pluginExitCopy";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { MEANING_ICONS, MEANING_TONE_CLASS } from "@/utils/meaningIcons";
import "./TerminalDisconnectOverlay.css";
import { quoteName } from "@/utils/joinWords";

/** Props for {@link TerminalPluginExitOverlay}. */
export interface TerminalPluginExitOverlayProps {
  tabId: string;
  /** Why the plugin process failed (from the tab's lifecycle region entry). */
  exit: PluginSessionExit;
  /**
   * Whether this tab is the active (visible) one. Moves focus to the first
   * enabled action when the overlay appears (#4514); background tabs never
   * steal focus.
   */
  isActive?: boolean;
}

/**
 * The crash overlay of a plugin tab:
 * shown when the session ended because its sandboxed plugin process crashed,
 * stopped responding, used too much memory or sent invalid data. Names the
 * plugin, says termiHub and the other sessions are unaffected, reports the
 * restart count from the `plugin-sandbox` region, and keeps the raw exit
 * reason ("Plugin process exited with signal 11") behind **Details**, as every
 * other failure strip keeps the backend's words (#9666).
 * Plugin types have no auto-reconnect, so the user decides:
 * **Restart session** or **Close tab**.
 *
 * A plugin that termiHub turned off after repeated crashes cannot restart, so
 * the strip offers **Switch on…** instead (#7160): it opens the plugin's own
 * page in Plugins (#8557), the one place its Switch on button is, and the text
 * says why. That page's crash banner shows the same exit reason as this
 * strip's Details (`pluginExitReason`).
 *
 * The strip has no dismiss "x" (#9666, as #9057 did for the agent-setup
 * strip): it is the tab's outcome and stays until the tab closes, so its only
 * actions are the next step and **Close tab**, and the tab's own "x" never has
 * a look-alike under it.
 *
 * A crash is a failure (#8286): the strip draws the failure octagon
 * (`MEANING_ICONS.failure`), as a failed connect does and as Settings ▸
 * Plugins draws a Crashed plugin, and the tab's mark is the failed octagon
 * too, named by this strip's heading (#8288, `PLUGIN_EXIT_HEADINGS`). Never the crossed monitor, which means "taken over by another termiHub".
 *
 * It is the session-end strip of #5908 (#5916): a full-width strip at the top
 * of the slot that pushes the terminal down below it, so the scrollback stays
 * fully visible; only the strip is a toast keep-clear zone.
 */
export function TerminalPluginExitOverlay({
  tabId,
  exit,
  isActive = false,
}: TerminalPluginExitOverlayProps) {
  const reconnectTerminal = useAppStore((s) => s.reconnectTerminal);
  const closeTab = useAppStore((s) => s.closeTab);
  const selectPlugin = useAppStore((s) => s.selectPlugin);
  const sandbox = usePluginSandbox();
  const process = sandbox.plugins[exit.pluginId]?.process;

  const handleRestart = useCallback(() => {
    reconnectTerminal(tabId);
  }, [tabId, reconnectTerminal]);

  const handleReenable = useCallback(() => {
    selectPlugin(exit.pluginId);
  }, [exit.pluginId, selectPlugin]);

  const handleClose = useCallback(() => {
    const leaf = findLeafByTab(getComposedLayout(useAppStore.getState()).rootPanel, tabId);
    if (leaf) closeTab(tabId, leaf.id);
  }, [tabId, closeTab]);

  const autoDisabled = process?.autoDisabled;
  let restartNote = "";
  if (autoDisabled) {
    // Its Switch on… button is right below; the text does not repeat it (#9850).
    restartNote = ` ${autoDisabled}.`;
  } else if (process && process.crashes > 0) {
    restartNote = ` termiHub restarted the plugin (${process.crashes} of ${process.maxRestarts}).`;
  }
  const heading = pluginExitHeading(exit.kind);
  const reason = pluginExitReason(exit.message);
  const subheading = `${quoteName(exit.pluginName)} ran in its own sandboxed process, so termiHub and your other sessions are not affected.${restartNote}`;

  return (
    <TerminalPaneNotice
      variant="plugin-exit"
      tone="error"
      data-testid="terminal-disconnect-overlay"
      bodyTestId="terminal-plugin-exit"
      icon={
        <MEANING_ICONS.failure
          size={PANE_NOTICE_ICON_SIZE}
          className={MEANING_TONE_CLASS.failure}
          data-testid="terminal-plugin-exit-icon"
        />
      }
      heading={heading}
      subheading={subheading}
      // A failure the user must act on (#4514). It is said in plain words, the
      // heading and the lead sentence; the raw reason stays behind Details.
      announce="assertive"
      autoFocusPrimaryAction={isActive}
      actions={
        <>
          {autoDisabled ? (
            <Button
              variant="primary"
              size="sm"
              icon={<Power size={ICON_SIZE.sm} />}
              onClick={handleReenable}
              data-testid="terminal-plugin-exit-reenable-btn"
            >
              Switch on…
            </Button>
          ) : (
            <Button
              variant="primary"
              size="sm"
              icon={<RotateCcw size={ICON_SIZE.sm} />}
              onClick={handleRestart}
              data-testid="terminal-plugin-exit-restart-btn"
            >
              Restart session
            </Button>
          )}
          <Button
            variant="secondary"
            size="sm"
            onClick={handleClose}
            data-testid="terminal-plugin-exit-close-btn"
          >
            Close tab
          </Button>
        </>
      }
    >
      <Disclosure
        className="terminal-disconnect-overlay__details"
        data-testid="terminal-plugin-exit-reason-details"
        summary="Details"
      >
        <pre
          className="terminal-disconnect-overlay__details-text"
          data-testid="terminal-plugin-exit-reason"
        >
          {reason}
        </pre>
      </Disclosure>
    </TerminalPaneNotice>
  );
}
