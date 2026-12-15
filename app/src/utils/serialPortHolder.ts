/**
 * Which other tab already has a serial port open (#7109).
 *
 * A serial port serves one reader at a time: a second session on it would
 * split the device's bytes between the two. Before a serial tab connects, the
 * terminal checks the open tabs for one already holding the same port — on
 * this computer, or on the same agent — and offers **Switch to tab** instead
 * of opening the port a second time. The backend refuses the second open as
 * well (an exclusive lock on Unix, exclusive `CreateFile` on Windows); this
 * check names the tab that holds it.
 */

import type { TerminalTab } from "@/types/terminal";
import { connectOverlayIdentity } from "@/utils/connectStages";

/** A serial port and where it is: on this computer, or on an agent. */
export interface SerialPortRef {
  /** The port's device path or name, as configured. */
  port: string;
  /** The agent the port is on; absent for a port on this computer. */
  agentId?: string;
}

/** The tab holding a serial port, enough to name it and switch to it. */
export interface SerialPortHolder {
  tabId: string;
  title: string;
  panelId: string;
}

/**
 * A port name in one canonical spelling, so two names of the same device
 * match: `/dev/cu.X` and `/dev/tty.X` are the call-out and dial-in nodes of
 * one macOS port, and Windows COM names ignore case and the `\\.\` prefix.
 */
export function normalizeSerialPort(port: string): string {
  const trimmed = port.trim();
  const win = trimmed.replace(/^\\\\\.\\/, "");
  if (/^com\d+$/i.test(win)) return win.toUpperCase();
  return trimmed.replace(/^\/dev\/(?:cu|tty)\.(.+)$/, "/dev/$1");
}

/** Whether `a` and `b` name the same port on the same machine. */
export function sameSerialPort(a: SerialPortRef, b: SerialPortRef): boolean {
  return (
    (a.agentId ?? "") === (b.agentId ?? "") &&
    normalizeSerialPort(a.port) === normalizeSerialPort(b.port)
  );
}

/** The serial port a tab opens, or `null` when it is not a serial terminal. */
export function serialPortOfTab(tab: Pick<TerminalTab, "config">): SerialPortRef | null {
  const identity = connectOverlayIdentity(tab.config);
  if (identity.sessionType !== "serial" || identity.serialPort === undefined) return null;
  if (identity.viaAgent) {
    // An agent tab that names no agent cannot be matched to another one.
    const agentId = identity.serialAgentId ?? identity.agentId;
    return agentId ? { port: identity.serialPort, agentId } : null;
  }
  return { port: identity.serialPort };
}

/**
 * The first tab other than `tabId` that holds the port `tabId` opens, among
 * `tabs`; `holdsPort` says whether a tab's session is open (or opening). `null`
 * when `tabId` is not a serial tab or no other tab holds its port.
 */
export function findSerialPortHolder(
  tabs: readonly TerminalTab[],
  tabId: string,
  holdsPort: (tab: TerminalTab) => boolean
): SerialPortHolder | null {
  const self = tabs.find((t) => t.id === tabId);
  const wanted = self ? serialPortOfTab(self) : null;
  if (!wanted) return null;
  for (const tab of tabs) {
    if (tab.id === tabId || tab.contentType !== "terminal") continue;
    const port = serialPortOfTab(tab);
    if (port && sameSerialPort(port, wanted) && holdsPort(tab)) {
      return { tabId: tab.id, title: tab.title, panelId: tab.panelId };
    }
  }
  return null;
}
