import type { ReactNode } from "react";
import { HelpTip } from "@/components/ui";
import "./SettingDefaultMarker.css";

export interface SettingsHelpTipProps {
  /** The field's visible label, used in the button's accessible name. */
  name: string;
  /** The longer explanation the "?" shows. */
  children: ReactNode;
  /** Test id of the "?" button; the help gets `<id>-content`. */
  "data-testid"?: string;
}

/**
 * The "?" beside a setting's label (#5843). A setting's hint stays one short
 * line; the details (limits, retention, the full font fallback list) move in
 * here, so a settings page does not read as a wall of text. It is the app's
 * one {@link HelpTip} (#6902): a click, Enter or Space opens and keeps it.
 */
export function SettingsHelpTip({ name, children, "data-testid": testId }: SettingsHelpTipProps) {
  return (
    <HelpTip name={name} className="settings-help-tip" data-testid={testId}>
      {children}
    </HelpTip>
  );
}
