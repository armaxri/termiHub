/**
 * The heading row every network tool panel starts with, and the tab's "Run on"
 * bar right below it (#7089). The run bar used to sit above the heading, so a
 * tool tab opened on "Run on" rather than on the tool's name; now every panel
 * reads heading, then where it runs, then its form.
 */

import { createContext, useContext, type ReactNode } from "react";

/**
 * The "Run on" bar of the tab a panel renders in, or `null`: a panel outside a
 * tab (a unit test) or a tool that picks its machine per item (the HTTP monitor)
 * has none.
 */
export const NetworkToolRunBarContext = createContext<ReactNode>(null);

interface NetworkPanelHeaderProps {
  /** The tool's name, or what the panel is doing (repairing a monitor). */
  title: ReactNode;
  titleTestId?: string;
  /** Buttons on the heading row's right. */
  actions?: ReactNode;
}

/** A network tool panel's heading row, then its tab's "Run on" bar. */
export function NetworkPanelHeader({ title, titleTestId, actions }: NetworkPanelHeaderProps) {
  const runBar = useContext(NetworkToolRunBarContext);
  return (
    <>
      <div className="network-panel__header">
        <span className="network-panel__title" data-testid={titleTestId}>
          {title}
        </span>
        {actions && <div className="network-panel__actions">{actions}</div>}
      </div>
      {runBar && (
        <div className="network-panel__runbar" data-testid="network-panel-runbar">
          {runBar}
        </div>
      )}
    </>
  );
}
