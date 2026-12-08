import { useCallback, useEffect } from "react";
import { FolderX, Pencil } from "lucide-react";
import { useAppStore } from "@/store/appStore";
import {
  dismissDirectoryFallback,
  requestDirectoryFallback,
  useDirectoryFallback,
} from "@/store/directoryFallbackStore";
import { useActiveWorkspace } from "@/services/workspaceSettings";
import { Button, ContentOverlay } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { t, tf } from "@/i18n/catalog";
import { clock } from "@/utils/clock";
import {
  directoryFallbackEdit,
  reportsDirectoryFallback,
  STARTING_DIRECTORY_FIELD,
  type DirectoryFallbackEdit,
} from "@/utils/directoryFallbackEdit";
import { DisconnectStrip } from "./DisconnectStrip";
import "./TerminalDisconnectOverlay.css";

interface DirectoryFallbackStripProps {
  tabId: string;
}

/**
 * The "starting directory not found" strip of a local shell tab (#6757),
 * and of a WSL shell tab (#7000).
 *
 * A local shell whose starting directory is missing starts in home, and the
 * terminal says so in a dim line (#6749). This strip, pinned to the top of the
 * pane like the session-end strip, says it where it cannot scroll away and
 * offers to fix it: **Edit connection** opens the saved connection (or agent
 * definition) on its starting directory, **Edit workspace** the workspace
 * whose default directory it was. The shell runs on; dismissing the strip
 * hides it for the rest of the session.
 */
export function DirectoryFallbackStrip({ tabId }: DirectoryFallbackStripProps) {
  const sessionId = useAppStore((s) => s.tabContent[tabId]?.sessionId ?? null);
  const tab = useAppStore((s) => s.tabContent[tabId]);
  const openConnectionEditorTab = useAppStore((s) => s.openConnectionEditorTab);
  const openAgentDefinitionEditorTab = useAppStore((s) => s.openAgentDefinitionEditorTab);
  const openWorkspaceEditorTab = useAppStore((s) => s.openWorkspaceEditorTab);
  const activeWorkspaceId = useActiveWorkspace()?.id ?? null;
  const localShell = tab ? reportsDirectoryFallback(tab) : false;
  const fallback = useDirectoryFallback(localShell ? sessionId : null);

  useEffect(() => {
    if (localShell && sessionId) requestDirectoryFallback(sessionId);
  }, [localShell, sessionId]);

  const edit: DirectoryFallbackEdit | null = tab
    ? directoryFallbackEdit(tab, activeWorkspaceId)
    : null;

  const handleEdit = useCallback(() => {
    if (!edit) return;
    const nonce = clock.now();
    switch (edit.kind) {
      case "connection":
        openConnectionEditorTab(edit.connectionId, undefined, {
          field: STARTING_DIRECTORY_FIELD,
          nonce,
        });
        return;
      case "agent-definition":
        openAgentDefinitionEditorTab(edit.agentId, edit.definitionId, undefined, {
          field: STARTING_DIRECTORY_FIELD,
          nonce,
        });
        return;
      case "workspace":
        openWorkspaceEditorTab(edit.workspaceId, { field: "defaultWorkingDirectory", nonce });
        return;
    }
  }, [edit, openConnectionEditorTab, openAgentDefinitionEditorTab, openWorkspaceEditorTab]);

  if (!fallback || !sessionId) return null;

  const startedIn = fallback.startedIn ?? t("terminal.directoryFallback.defaultDirectory");
  const heading = t("terminal.directoryFallback.heading");
  const subheading = tf("terminal.directoryFallback.detail", {
    missing: fallback.missing,
    startedIn,
  });

  return (
    <DisconnectStrip
      variant="directory-fallback"
      tone="warning"
      onDismiss={() => dismissDirectoryFallback(sessionId)}
      dismissLabel={t("terminal.directoryFallback.dismiss")}
      testId="directory-fallback-strip"
      dismissTestId="directory-fallback-dismiss-btn"
    >
      <ContentOverlay
        className="terminal-disconnect-overlay__body"
        icon={<FolderX size={ICON_SIZE.md} className="terminal-disconnect-overlay__icon" />}
        heading={heading}
        subheading={subheading}
        announce="polite"
        // The shell is live and the user may be typing in it: keep focus.
        autoFocusPrimaryAction={false}
        actions={
          edit ? (
            <Button
              variant="secondary"
              size="sm"
              icon={<Pencil size={ICON_SIZE.sm} />}
              onClick={handleEdit}
              data-testid="directory-fallback-edit-btn"
            >
              {edit.kind === "workspace"
                ? t("terminal.directoryFallback.editWorkspace")
                : t("terminal.directoryFallback.editConnection")}
            </Button>
          ) : undefined
        }
      />
    </DisconnectStrip>
  );
}
