import { AppWindow, LayoutGrid } from "lucide-react";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import {
  Button,
  DeleteMenuItem,
  MoveMenuItems,
  DuplicateMenuItem,
  EditMenuItem,
  MenuItem,
  MenuSeparator,
  RenameMenuItem,
  Tooltip,
  type InlineRenameInputProps,
} from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import {
  ROW_ACTION_BUTTON_SIZE,
  ROW_ACTION_ICON_SIZE,
  rowActionsClassName,
} from "@/components/ui/rowState";
import { TreeListRow, TreeRowMark, type TreeListRowRoving } from "@/components/Sidebar/TreeListRow";
import { BLOCKED_WORD, blockedMark, warningMark, wordMark } from "@/components/Sidebar/wordMark";
import { ON_ITS_WAY_WORDS, runStateMark } from "@/components/Sidebar/runStateMark";
import { quoteName } from "@/utils/joinWords";
import type { OpensNothing } from "./useWorkspaceRowFacts";
import { treeRowPaddingLeft } from "@/components/Sidebar/TreeRow";
import { useReorderRow } from "@/hooks/useListReorder";
import { WorkspaceSummary } from "@/types/workspace";
import type { SearchHit } from "@/utils/searchHighlight";
import { t, tf } from "@/i18n/catalog";
import { localKeyShortcut } from "@/services/localKeys";
import { rowTooltip } from "@/utils/rowTooltip";
import { LeaveWorkspaceMenuItem } from "./LeaveWorkspaceMenuItem";
import { MoveToFolderSubmenu } from "@/components/Sidebar/MoveToFolderSubmenu";
import { BulkRowMenuItems } from "@/components/Sidebar/BulkRowMenuItems";
import type { FolderMoveTarget } from "@/utils/connectionKeyboardMove";
import { WORKSPACE_REORDER_TYPE } from "./useWorkspaceTree";

/**
 * What the active workspace's mark says (#6523): its word, then what it means.
 * While the open tabs differ from its saved layout it reads "Active · changed"
 * and says so (#8956).
 */
function activeMark(changed = false) {
  if (!changed) return wordMark("workspace.activeMarker", t("workspace.tooltip.active"));
  const shown = `${t("workspace.activeMarker")} · ${t("workspace.changedMarker")}`;
  return {
    ...wordMark("workspace.activeMarker", shown, t("workspace.tooltip.changed")),
    qualifier: "workspace.changedMarker" as const,
  };
}

/**
 * What a workspace's held mark says (#8545): the shared "Blocked" mark of every
 * list, with how many imported commands and connections wait for confirmation.
 */
function heldMark(count: number) {
  return blockedMark(
    tf(count === 1 ? "workspace.tooltip.heldImport" : "workspace.tooltip.heldImports", { count })
  );
}

/**
 * What a launching workspace's mark says (#9276): the shared on-its-way mark,
 * the spinner and "Launching", the same one a starting service draws.
 */
function launchingMark(name: string) {
  return runStateMark("launching", tf("workspace.launching", { name: quoteName(name) }));
}

/**
 * What the mark of a workspace that would open nothing says (#9277): the
 * shared warning mark, and why.
 */
function opensNothingMark(why: OpensNothing) {
  return warningMark(
    t(why === "empty" ? "workspace.opensNothing.empty" : "workspace.opensNothing.deleted")
  );
}

/** The states a workspace row may be in besides its name. */
export interface WorkspaceRowStates {
  active?: boolean;
  heldImports?: number;
  changed?: boolean;
  /** It is launching now (#9276). */
  launching?: boolean;
  /** Why it would open nothing (#9277), or `null`. */
  opensNothing?: OpensNothing | null;
}

/**
 * The workspace row's tooltip lines under its name (#5770, #8199), the shared
 * recipe: what its marks say (launching, held, opens nothing, "Active"), then
 * its description and how many tabs it opens, in how many groups.
 */
export function workspaceRowTooltip(
  workspace: WorkspaceSummary,
  {
    active = false,
    heldImports = 0,
    changed = false,
    launching = false,
    opensNothing = null,
  }: WorkspaceRowStates = {}
): string[] {
  const count = workspace.connectionCount;
  const states = [
    launching ? launchingMark(workspace.name).text : null,
    heldImports > 0 ? heldMark(heldImports).text : null,
    opensNothing ? opensNothingMark(opensNothing).text : null,
    active ? activeMark(changed).text : null,
  ].filter((state): state is string => state !== null);
  return rowTooltip({
    state: states.length > 0 ? states.join(" · ") : null,
    facts: [
      workspace.description?.trim(),
      count === 0
        ? null
        : workspace.groupCount && workspace.groupCount > 1
          ? tf("workspace.tooltip.tabsInGroups", { count, groups: workspace.groupCount })
          : tf(count === 1 ? "workspace.tooltip.tab" : "workspace.tooltip.tabs", { count }),
    ],
  });
}

export interface WorkspaceListItemProps {
  workspace: WorkspaceSummary;
  onLaunch: (workspaceId: string) => void;
  /**
   * Show the open tabs (#9152): the active row's first action and
   * double-click, since launching it again would only end every session.
   */
  onShowTabs: () => void;
  /** Reopen the active workspace as saved, after a confirm (#9152). */
  onRevert: (workspaceId: string) => void;
  /** Open it in new windows, keeping the open tabs running (#9152). */
  onOpenInNewWindow: (workspaceId: string) => void;
  onEdit: (workspaceId: string) => void;
  /** Rename it in place (F2, the menu's Rename). */
  onRename: (workspaceId: string) => void;
  onDuplicate: (workspaceId: string) => void;
  onDelete: (workspaceId: string) => void;
  /**
   * The size of the multi-selection the row is in, 0 for none (#9685): its
   * menu then offers the bulk Move to folder and Delete.
   */
  bulkCount?: number;
  /**
   * The name of the workspace whose launch is in flight, or `null` (#1146).
   * Every row's Launch is disabled meanwhile and says why; a second launch by
   * double-click or Enter is refused by the store with a toast (#9276).
   */
  launchingName?: string | null;
  /**
   * This workspace is the one launching (#9276): the row carries the shared
   * on-its-way mark ("Launching" with its spinner) and `aria-busy`.
   */
  launching?: boolean;
  /**
   * Why it would open nothing (#9277), or `null`: the row carries the shared
   * warning mark before anyone launches it.
   */
  opensNothing?: OpensNothing | null;
  /**
   * The open tabs come from this workspace (#6523): the row's mark says
   * "Active", and the row carries `aria-current` (#7905: a marker, not a
   * second selection style).
   */
  active?: boolean;
  /**
   * The open tabs differ from this active workspace's saved layout (#8956):
   * the mark reads "Active · changed".
   */
  changed?: boolean;
  /**
   * The active workspace's open tabs may differ from its saved layout
   * (changed, or not known in this window): the menu offers "Revert to saved…"
   * (#9152).
   */
  revertable?: boolean;
  /** It was just saved from its editor: the shared just-saved mark (#8029). */
  justSaved?: boolean;
  /**
   * How many imported commands and connections wait for confirmation on this
   * machine (#8545): above zero, the row carries the shared "Blocked" mark,
   * which wins over "Active" since it asks for something.
   */
  heldImports?: number;
  /** The list's roving-focus props for the row (ref included); a lone row when left out. */
  rowProps?: TreeListRowRoving;
  /** The list's workspace names, for the name's sibling-aware cut (#6461). */
  siblingNames?: readonly string[];
  /** The inline rename field while the row is being renamed (#7908). */
  rename?: InlineRenameInputProps;
  /** Move it one row up (`-1`) or down (`1`) in the user's order (#7906). */
  onMove?: (workspaceId: string, delta: -1 | 1) => void;
  /** Whether it can move up / down (the first / last row cannot). */
  canMove?: (workspaceId: string, delta: -1 | 1) => boolean;
  /** Why the row matched the search (#8570); nothing while none runs. */
  searchHit?: SearchHit;
  /** How deep it sits in the folder tree (#9419); 0 at the top level. */
  depth?: number;
  /** Every folder by its path, for "Move to folder ▸" (#9419). */
  folderTargets?: readonly FolderMoveTarget[];
  /** Put it into a folder (`null` = the top level) (#9419). */
  onMoveToFolder?: (workspaceId: string, folderId: string | null) => void;
}

/**
 * One workspace in the sidebar, on the shared tree row (#8114): its icon, its
 * name on one line and, for the workspace the open tabs come from, the muted
 * word "Active". Launch (Show tabs on the active row, #9152) and "…" show on
 * hover, focus and selection; its description and what it opens are its
 * tooltip.
 */
export function WorkspaceListItem({
  workspace,
  onLaunch,
  onShowTabs,
  onRevert,
  onOpenInNewWindow,
  onEdit,
  onRename,
  onDuplicate,
  onDelete,
  bulkCount = 0,
  launchingName = null,
  launching = false,
  opensNothing = null,
  active = false,
  changed = false,
  revertable = false,
  justSaved = false,
  heldImports = 0,
  rowProps,
  siblingNames,
  rename,
  onMove,
  canMove,
  searchHit,
  depth = 0,
  folderTargets,
  onMoveToFolder,
}: WorkspaceListItemProps) {
  const id = workspace.id;
  const launchDisabled = launchingName !== null;
  // Why Launch is off while a workspace launches (#9276).
  const launchWait = launchingName
    ? tf("workspace.launching.wait", { name: quoteName(launchingName) })
    : undefined;
  const states: WorkspaceRowStates = { active, heldImports, changed, launching, opensNothing };
  // The shared reorder row (#7906): drag it onto another workspace to put it
  // there, as in Connections. Not while its name is being edited.
  // It moves among the rows of its own folder; dropped on a row of another
  // folder it goes into that folder (#9419).
  const folderId = workspace.folderId ?? null;
  const reorder = useReorderRow({
    id,
    type: WORKSPACE_REORDER_TYPE,
    data: { folderId },
    accepts: (dragged) => ((dragged.folderId as string | null | undefined) ?? null) === folderId,
    disabled: rename !== undefined,
  });
  // One item list for the right-click menu, "…" and Shift+F10 (#7908). The
  // active row's first item shows its tabs instead of launching it again
  // (#9152); reopening it as saved is the explicit "Revert to saved…".
  const menu =
    bulkCount > 0 ? (
      <BulkRowMenuItems
        count={bulkCount}
        nouns="workspaces"
        folderTargets={folderTargets}
        onMoveToFolder={onMoveToFolder && ((target) => onMoveToFolder(id, target))}
        onDelete={() => onDelete(id)}
        testIdPrefix="workspace-bulk"
      />
    ) : (
      <>
        {active ? (
          <MenuItem
            icon={<MEANING_ICONS.runningSessions size={ICON_SIZE.sm} />}
            shortcut={localKeyShortcut("listRow", "activate")}
            onSelect={onShowTabs}
            data-testid={`workspace-menu-show-tabs-${id}`}
          >
            {t("workspace.showTabs")}
          </MenuItem>
        ) : (
          <MenuItem
            icon={<MEANING_ICONS.connect size={ICON_SIZE.sm} />}
            disabledReason={launchWait}
            description={launchWait}
            shortcut={localKeyShortcut("listRow", "activate")}
            onSelect={() => onLaunch(id)}
            data-testid={`workspace-menu-launch-${id}`}
          >
            Launch
          </MenuItem>
        )}
        <MenuItem
          icon={<AppWindow size={ICON_SIZE.sm} />}
          onSelect={() => onOpenInNewWindow(id)}
          data-testid={`workspace-menu-new-window-${id}`}
        >
          {t("workspace.openInNewWindow")}
        </MenuItem>
        {active && revertable && (
          <MenuItem
            icon={<MEANING_ICONS.runAgain size={ICON_SIZE.sm} />}
            disabledReason={launchWait}
            description={launchWait}
            onSelect={() => onRevert(id)}
            data-testid={`workspace-menu-revert-${id}`}
          >
            {t("workspace.revert")}
          </MenuItem>
        )}
        {/* The active workspace can be left (#8543): its settings stop applying. */}
        {active && <LeaveWorkspaceMenuItem testId={`workspace-menu-leave-${id}`} />}
        <MenuSeparator />
        <EditMenuItem onSelect={() => onEdit(id)} testId={`workspace-edit-${id}`} />
        <RenameMenuItem onSelect={() => onRename(id)} testId={`workspace-rename-${id}`} />
        <DuplicateMenuItem onSelect={() => onDuplicate(id)} testId={`workspace-duplicate-${id}`} />
        {onMoveToFolder && folderTargets && (
          <MoveToFolderSubmenu
            currentFolderId={folderId}
            targets={folderTargets}
            onMove={(target) => onMoveToFolder(id, target)}
            testIdPrefix={`workspace-menu-move-folder-${id}`}
          />
        )}
        {onMove && (
          <MoveMenuItems
            onMove={(delta) => onMove(id, delta)}
            canMoveUp={canMove?.(id, -1) ?? true}
            canMoveDown={canMove?.(id, 1) ?? true}
            testIdOf={(d) => `workspace-move-${d}-${id}`}
          />
        )}
        <DeleteMenuItem onSelect={() => onDelete(id)} testId={`workspace-delete-${id}`} />
      </>
    );

  // The row's one hover action, as Connect is on a connection: Launch, or on
  // the active row Show tabs (#9152).
  const showTabs = (
    <Tooltip content={t("workspace.showTabs")} side="top">
      <Button
        variant="ghost"
        size={ROW_ACTION_BUTTON_SIZE}
        iconOnly
        className={`connection-tree__connect ${rowActionsClassName()}`}
        aria-label={`${t("workspace.showTabs")}: ${workspace.name}`}
        // Pointer-only, as the tree's "…": Enter and the menu's Show tabs reach it.
        aria-hidden="true"
        tabIndex={-1}
        data-testid={`workspace-show-tabs-${id}`}
        icon={<MEANING_ICONS.runningSessions size={ROW_ACTION_ICON_SIZE} />}
        onClick={(e) => {
          e.stopPropagation();
          onShowTabs();
        }}
        onDoubleClick={(e) => e.stopPropagation()}
      />
    </Tooltip>
  );
  const launch = (
    <Tooltip content={launchWait ?? "Launch"} side="top">
      <Button
        variant="ghost"
        size={ROW_ACTION_BUTTON_SIZE}
        iconOnly
        className={`connection-tree__connect ${rowActionsClassName()}`}
        aria-label={`Launch ${workspace.name}`}
        // Pointer-only, as the tree's "…": Enter and the menu's Launch reach it.
        aria-hidden="true"
        tabIndex={-1}
        data-testid={`workspace-launch-${id}`}
        // Off while any workspace launches; the launching row's mark shows the
        // spinner, never every row's button (#9276).
        disabled={launchDisabled}
        icon={<MEANING_ICONS.connect size={ROW_ACTION_ICON_SIZE} />}
        onClick={(e) => {
          e.stopPropagation();
          onLaunch(id);
        }}
        onDoubleClick={(e) => e.stopPropagation()}
      />
    </Tooltip>
  );

  return (
    <TreeListRow
      menu={menu}
      name={workspace.name}
      siblingNames={siblingNames}
      searchHit={searchHit}
      icon={<LayoutGrid size={ICON_SIZE.md} aria-hidden="true" />}
      mark={
        launching ? (
          <TreeRowMark {...launchingMark(workspace.name)} testId={`workspace-launching-${id}`} />
        ) : heldImports > 0 ? (
          <TreeRowMark {...heldMark(heldImports)} testId={`workspace-held-${id}`} />
        ) : opensNothing ? (
          <TreeRowMark
            {...opensNothingMark(opensNothing)}
            testId={`workspace-opens-nothing-${id}`}
          />
        ) : active ? (
          <TreeRowMark {...activeMark(changed)} testId={`workspace-active-${id}`} />
        ) : null
      }
      action={active ? showTabs : launch}
      details={workspaceRowTooltip(workspace, states)}
      ariaLabel={[
        workspace.name,
        launching ? t(ON_ITS_WAY_WORDS.launching) : null,
        heldImports > 0 ? t(BLOCKED_WORD) : null,
        opensNothing ? opensNothingMark(opensNothing).text : null,
        active ? t("workspace.activeMarker") : null,
        active && changed ? t("workspace.changedMarker") : null,
      ]
        .filter(Boolean)
        .join(", ")}
      rowProps={rowProps}
      justSaved={justSaved}
      indentPx={treeRowPaddingLeft(depth)}
      reorder={reorder}
      rename={rename}
      // During a launch the store refuses this one and says so (#9276).
      onDoubleClick={() => (active ? onShowTabs() : onLaunch(id))}
      current={active}
      busy={launching}
      wrapperTestId={`workspace-row-${id}`}
      testId={`workspace-item-${id}`}
      nameTestId={`workspace-name-${id}`}
      moreTestId={`workspace-more-${id}`}
      renameTestId={`workspace-rename-row-${id}`}
      dataAttributes={{ "data-active": active ? "true" : undefined }}
    />
  );
}
