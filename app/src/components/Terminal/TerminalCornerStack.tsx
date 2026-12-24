import type { ReactNode } from "react";
import "./TerminalCornerStack.css";

interface TerminalCornerStackProps {
  /** The corner chips, top to bottom (#8498). */
  children: ReactNode;
}

/**
 * The one placement for the chips in a terminal's bottom-right corner (#8498):
 * the text size level and the "Latest output" pill. It clears the scroll
 * gutter and the horizontal scrollbar, and stacks the chips in a column, so
 * two chips shown at once sit one above the other and never overlap.
 */
export function TerminalCornerStack({ children }: TerminalCornerStackProps) {
  return (
    <div className="terminal-corner-stack" data-testid="terminal-corner-stack">
      {children}
    </div>
  );
}
