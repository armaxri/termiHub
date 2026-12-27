import type React from "react";
import type { DetectedTargetSource } from "@/components/DynamicForm/SchemaTargetField";

/**
 * Key of the WSL schema's notice for an unreadable distribution list; mirrors
 * `LIST_UNREADABLE_NOTICE_KEY` in `crates/core/src/backends/wsl_schema.rs`.
 */
export const WSL_LIST_UNREADABLE_NOTICE_KEY = "distributionListUnreadable";

/** The command the "couldn't list" message names, shown as code (#8848). */
const STATUS_COMMAND = "wsl --status";

/** `message` with the {@link STATUS_COMMAND} it names shown as code. */
function withStatusCommand(message: string): React.ReactNode {
  const [before, ...rest] = message.split(STATUS_COMMAND);
  if (rest.length === 0) return message;
  return (
    <>
      {before}
      <code>{STATUS_COMMAND}</code>
      {rest.join(STATUS_COMMAND)}
    </>
  );
}

/**
 * The WSL form's Distribution as a detected-target picker (#9505): the
 * installed distributions with WSL's default marked, one Refresh (also run
 * when the form opens), "N found", how to install one when none is
 * (#6991), and why the list could not be read when it could not (#8848).
 * `onRefresh` is absent where this computer cannot re-detect (an agent's
 * WSL form), so no Refresh is offered there.
 */
export function wslDetectedTarget(onRefresh?: () => Promise<void>): DetectedTargetSource {
  return {
    key: "distribution",
    unavailableNoticeKey: WSL_LIST_UNREADABLE_NOTICE_KEY,
    onRefresh,
    refreshLabel: "Refresh distribution list",
    toggleLabel: "Show installed distributions",
    countText: (count) => (count === 1 ? "1 distribution found" : `${count} distributions found`),
    emptyText: (
      <>
        No WSL distributions are installed. Install one with <code>wsl --install</code>
        {onRefresh ? ", then refresh." : "."}
      </>
    ),
    formatReason: withStatusCommand,
  };
}
