import { useEffect, useRef } from "react";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { BreakableToken, Button } from "@/components/ui";
import { useAutomationEditor } from "./automationEditorStore";
import { clock } from "@/utils/clock";

import { ICON_SIZE } from "@/components/ui/iconSize";
/** The way back to the automation editor while it has stepped aside. */
export function EditorAsideBar() {
  const editing = useAutomationEditor((s) => s.editing);
  const aside = useAutomationEditor((s) => s.aside);
  const setAside = useAutomationEditor((s) => s.setAside);
  const back = useRef<HTMLButtonElement>(null);
  const shown = editing !== null && aside;
  // Else the closing editor gives the focus to the row's button, whose tooltip then
  // covers Run.
  useEffect(() => {
    if (!shown) return;
    const timer = clock.setTimeout(() => back.current?.focus());
    return () => clock.clearTimeout(timer);
  }, [shown]);
  if (!editing || !aside) return null;
  const name = editing.automation.name;
  return (
    <div className="recording-bar" data-testid="automation-editor-aside">
      <MEANING_ICONS.automation size={ICON_SIZE.sm} aria-hidden="true" />
      <span className="recording-bar__text" role="status">
        {name ? <BreakableToken text={`“${name}”`} /> : "The new automation"} is still open. Your
        changes are kept, not saved yet.
      </span>
      <Button
        ref={back}
        size="sm"
        onClick={() => setAside(false)}
        data-testid="automation-editor-aside-return"
      >
        Return to it
      </Button>
    </div>
  );
}
