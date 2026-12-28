import React from "react";
import { actionTitle } from "@/services/actionLabel";
import { getActionAccelerator } from "@/services/keybindings";
import { Tooltip, type TooltipProps } from "./Tooltip";

/** Props for {@link ActionKeyTooltip}. */
export interface ActionKeyTooltipProps {
  /** The bindable command the control runs (`services/keybindings.ts`). */
  action: string;
  /** The control, which shows the command's name itself. */
  children: React.ReactElement;
  /** Preferred side of the control to render on. */
  side?: TooltipProps["side"];
}

/**
 * The key bound to a control's command (#9777), for a control that shows the
 * command's name already: a labelled button, a launcher row. While a key is
 * bound, its tooltip reads "Ping host… (Ctrl+Alt+P)" (`actionTitle`); while
 * none is, it has no tooltip, which would only repeat the visible name.
 */
export function ActionKeyTooltip({ action, children, side = "bottom" }: ActionKeyTooltipProps) {
  const bound = getActionAccelerator(action) !== null;
  return (
    <Tooltip content={actionTitle(action)} side={side} disabled={!bound}>
      {children}
    </Tooltip>
  );
}
