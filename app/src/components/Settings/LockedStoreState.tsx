import React from "react";
import { FolderOpen } from "lucide-react";
import { Button, EmptyState, InlineStatus } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { useAppStore } from "@/store/appStore";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { fileManagerActionLabel } from "@/utils/platform";
import { LOCKED_STORE_DESCRIPTION, lockedStoreTitle, type LockedStore } from "@/utils/lockedStores";
import { useNewerDataActions } from "./useNewerDataActions";

/** Props of {@link LockedStoreState}. */
export interface LockedStoreStateProps {
  /** The locked stores this list shows (at least one). */
  stores: readonly LockedStore[];
  /**
   * `sidebar` (default): in a sidebar list, in place of its first-use empty.
   * `card`: the empty window's large card, in place of the first-run welcome.
   */
  variant?: "sidebar" | "card";
  /** Ways to start that still work here (the window's New terminal). */
  children?: React.ReactNode;
  /** Test hook for the wrapper; the actions' ids derive from it. */
  "data-testid"?: string;
}

/**
 * The one state of a list whose store a newer termiHub saved (#9368): the
 * Connections, Services and Workspaces sidebars and the empty window all
 * render it, so a locked list never looks like a fresh install.
 *
 * It says what happened and that nothing is lost, and offers the recovery
 * dialog's two ways forward ({@link useNewerDataActions}): **Get the latest
 * version** and **Show in folder**, plus **What happened?**, which reopens the
 * recovery dialog. It offers no create or import: they cannot be saved here.
 *
 * It is not a first-use empty (`SidebarEmptyState`, "No <things> yet"): the
 * things exist, this version just cannot show them.
 */
export function LockedStoreState({
  stores,
  variant = "sidebar",
  children,
  "data-testid": testId = "locked-store-state",
}: LockedStoreStateProps): React.ReactElement {
  const setRecoveryDialogOpen = useAppStore((s) => s.setRecoveryDialogOpen);
  const { getLatest, showDataFolder, folderError } = useNewerDataActions();
  const card = variant === "card";

  const ways = (
    <>
      <Button
        variant="primary"
        size="sm"
        icon={<MEANING_ICONS.update size={ICON_SIZE.sm} aria-hidden="true" />}
        onClick={getLatest}
        data-testid={`${testId}-get-latest`}
      >
        Get the latest version
      </Button>
      <Button
        variant="secondary"
        size="sm"
        icon={<FolderOpen size={ICON_SIZE.sm} aria-hidden="true" />}
        onClick={() => void showDataFolder()}
        data-testid={`${testId}-show-folder`}
      >
        {fileManagerActionLabel()}
      </Button>
      {children}
    </>
  );
  const more = (
    <>
      <Button
        variant="ghost"
        size="sm"
        onClick={() => setRecoveryDialogOpen(true)}
        data-testid={`${testId}-details`}
      >
        What happened?
      </Button>
      <InlineStatus kind="error" message={folderError} testId={`${testId}-folder-error`} />
    </>
  );

  return (
    <EmptyState
      variant={variant}
      tone="warning"
      icon={<MEANING_ICONS.warning size={card ? ICON_SIZE.xl : ICON_SIZE.md} aria-hidden />}
      title={lockedStoreTitle(stores)}
      description={LOCKED_STORE_DESCRIPTION}
      data-testid={testId}
      action={
        card ? (
          // The empty window's own action layout (EmptyWindowState.css).
          <div className="empty-window__actions">
            <div className="empty-window__row">{ways}</div>
            {more}
          </div>
        ) : (
          <>
            {ways}
            {more}
          </>
        )
      }
    />
  );
}
