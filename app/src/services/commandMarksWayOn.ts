import { useAppStore } from "@/store/appStore";
import { currentConnectionsView } from "@/store/connectionsBridge";
import { settingAnchor } from "@/components/Settings/settingsAnchors";
import type { TerminalTab } from "@/types/terminal";
import { clock } from "@/utils/clock";
import type { CommandWayOn } from "@/services/contextCommands";

/** The schema key of a connection's "Command marks (shell hook)" switch. */
export const SHELL_HOOK_FIELD = "shellIntegration";

/** The way on that opens a connection's editor on its shell-hook switch. */
const EDIT_CONNECTION = "Edit connection";
/** The way on that opens Settings ▸ Terminal at the shell-hook default. */
const OPEN_SETTINGS = "Open settings";

/** Whether connection type `typeId`'s form has the shell-hook switch. */
function typeHasShellHook(typeId: string): boolean {
  const info = useAppStore.getState().connectionTypes.find((t) => t.typeId === typeId);
  return !!info?.schema.groups.some((g) => g.fields.some((f) => f.key === SHELL_HOOK_FIELD));
}

/** The agent definition an agent session tab was opened from, if any. */
function agentDefinitionOf(tab: TerminalTab): { agentId: string; definitionId: string } | null {
  if (tab.config?.type !== "remote-session") return null;
  const cfg = tab.config.config as { agentId?: unknown; definitionId?: unknown } | undefined;
  const { agentId, definitionId } = cfg ?? {};
  return typeof agentId === "string" && agentId && typeof definitionId === "string" && definitionId
    ? { agentId, definitionId }
    : null;
}

/**
 * Where a terminal whose shell sends no command marks gets them (#10258): its
 * saved connection's shell-hook switch (or its agent definition's), else the
 * Settings ▸ Terminal default for new sessions. The palette's command-mark
 * commands offer it on their blocked rows.
 */
export function commandMarksWayOn(tab: TerminalTab | null): CommandWayOn {
  const focus = () => ({ field: SHELL_HOOK_FIELD, nonce: clock.now() });
  const agent = tab ? agentDefinitionOf(tab) : null;
  if (agent) {
    return {
      label: EDIT_CONNECTION,
      run: () =>
        useAppStore
          .getState()
          .openAgentDefinitionEditorTab(agent.agentId, agent.definitionId, undefined, focus()),
    };
  }
  const connectionId = tab?.connectionId;
  const saved = connectionId
    ? currentConnectionsView().connections.find((c) => c.id === connectionId)
    : undefined;
  if (saved && typeHasShellHook(saved.config.type)) {
    return {
      label: EDIT_CONNECTION,
      run: () => useAppStore.getState().openConnectionEditorTab(saved.id, undefined, focus()),
    };
  }
  return {
    label: OPEN_SETTINGS,
    run: () =>
      useAppStore.getState().openSettingsTab({
        category: "terminal",
        section: settingAnchor("defaultShellIntegration"),
      }),
  };
}
