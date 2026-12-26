import { useRef } from "react";
import {
  Gauge,
  ListIndentDecrease,
  ListIndentIncrease,
  ListTree,
  MoreHorizontal,
  Plus,
  ShieldAlert,
} from "lucide-react";
import {
  Button,
  DropdownMenuContent,
  DropdownMenuRoot,
  DropdownMenuTrigger,
  MenuItem,
  MenuSeparator,
  useModalPortalContainer,
} from "@/components/ui";
import { DeleteMenuItem, DuplicateMenuItem, MoveMenuItems } from "@/components/ui/RowMenuItems";
import { MoveToFolderSubmenu } from "@/components/Sidebar/MoveToFolderSubmenu";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { stepMoveOutInHint } from "./stepKeys";
import { stepKindIcon } from "./stepMeta";
import type { StepListRef, StepListTarget, WrapKind } from "./stepMoves";

/** The submenu's id of a list: `null` for the automation's own steps. */
function listKey(ref: StepListRef): string | null {
  return ref.parent === null ? null : `${ref.parent}:${ref.list}`;
}

/** Props of {@link StepRowMenu}. */
export interface StepRowMenuProps {
  /** Path of the step (`0`, `2-then-1`). */
  path: string;
  /** Position in its list, from 0. */
  index: number;
  total: number;
  /**
   * Choose a step to add right after this one: the list opens its "Add step"
   * menu at the gap below, marked, once this menu has closed (#8299).
   */
  onAddBelow: () => void;
  /** Show the step's failure options; absent for a step that has none. */
  onFailure?: () => void;
  /** Show the step's typing speed; absent for a step that does not type keys. */
  onSpeed?: () => void;
  onMove: (direction: -1 | 1) => void;
  /** Every list the step can move to (#9306): its own steps' and every branch's. */
  moveTargets: readonly StepListTarget[];
  /** The list the step is in, marked "current" in "Move to ▸". */
  currentList?: StepListRef;
  /** Move the step to the end of a list. */
  onMoveTo: (to: StepListRef) => void;
  /** Move the step out of its condition or loop; absent at the top level. */
  onMoveOut?: () => void;
  /** Move it into the condition or loop right above; absent when that step holds none. */
  onMoveInto?: () => void;
  /** The list "Move into" goes to ("Loop 3 › Do"). */
  intoLabel?: string;
  /** Put the step into a new Condition or Loop. */
  onWrap: (kind: WrapKind) => void;
  onDuplicate: () => void;
  onDelete: () => void;
}

/**
 * A step row's "…" menu: its options and what can be done with it (#5818). The
 * moves, Duplicate and Delete are the shared row-menu items, with the same
 * words, glyphs and key hints as in every list (#9306).
 */
export function StepRowMenu({
  path,
  index,
  total,
  onAddBelow,
  onFailure,
  onSpeed,
  onMove,
  moveTargets,
  currentList,
  onMoveTo,
  onMoveOut,
  onMoveInto,
  intoLabel,
  onWrap,
  onDuplicate,
  onDelete,
}: StepRowMenuProps) {
  const portalContainer = useModalPortalContainer();
  // An entry that opens or moves focus elsewhere must not lose it to the button.
  const afterClose = useRef<(() => void) | null>(null);
  const later = (action: () => void) => () => {
    afterClose.current = action;
  };

  return (
    <DropdownMenuRoot>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          iconOnly
          icon={<MoreHorizontal size={ICON_SIZE.sm} />}
          aria-label={`More options for step ${index + 1}`}
          data-testid={`automation-editor-step-more-${path}`}
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        container={portalContainer}
        align="end"
        sideOffset={4}
        onCloseAutoFocus={(e) => {
          const action = afterClose.current;
          if (!action) return;
          afterClose.current = null;
          e.preventDefault();
          action();
        }}
      >
        {onSpeed && (
          <MenuItem
            icon={<Gauge size={ICON_SIZE.sm} />}
            onSelect={later(onSpeed)}
            data-testid={`automation-editor-step-speed-menu-${path}`}
          >
            Typing speed…
          </MenuItem>
        )}
        {onFailure && (
          <MenuItem
            icon={<ShieldAlert size={ICON_SIZE.sm} />}
            onSelect={later(onFailure)}
            data-testid={`automation-editor-step-failure-menu-${path}`}
          >
            If this step fails…
          </MenuItem>
        )}
        {(onSpeed || onFailure) && <MenuSeparator />}
        {/* Not a flyout: one beside this menu covered the steps it is about. The
            kinds open where the step will go, as the "+" between rows does (#8299). */}
        <MenuItem
          icon={<Plus size={ICON_SIZE.sm} />}
          onSelect={later(onAddBelow)}
          data-testid={`automation-editor-step-add-below-${path}`}
        >
          Add step below…
        </MenuItem>
        <MenuSeparator />
        <MoveMenuItems
          onMove={onMove}
          canMoveUp={index > 0}
          canMoveDown={index < total - 1}
          testIdOf={(direction) => `automation-editor-step-${direction}-${path}`}
        />
        {onMoveOut && (
          <MenuItem
            icon={<ListIndentDecrease size={ICON_SIZE.sm} />}
            onSelect={onMoveOut}
            shortcut={stepMoveOutInHint("out")}
            data-testid={`automation-editor-step-move-out-${path}`}
          >
            Move out
          </MenuItem>
        )}
        {onMoveInto && intoLabel && (
          <MenuItem
            icon={<ListIndentIncrease size={ICON_SIZE.sm} />}
            onSelect={onMoveInto}
            shortcut={stepMoveOutInHint("into")}
            data-testid={`automation-editor-step-move-into-${path}`}
          >
            Move into {intoLabel}
          </MenuItem>
        )}
        {/* Only where there is another list to go to. */}
        {moveTargets.length > 1 && (
          <MoveToFolderSubmenu
            label="Move to"
            rootLabel="Steps"
            itemIcon={ListTree}
            triggerIcon={ListTree}
            currentFolderId={currentList ? listKey(currentList) : undefined}
            targets={moveTargets.flatMap((target) => {
              const id = listKey(target.ref);
              return id === null ? [] : [{ id, label: target.label }];
            })}
            onMove={(id) =>
              onMoveTo(
                moveTargets.find((target) => listKey(target.ref) === id)?.ref ?? {
                  parent: null,
                  list: null,
                }
              )
            }
            testIdPrefix={`automation-editor-step-move-to-${path}`}
          />
        )}
        <MenuItem
          icon={<WrapIcon kind="conditional" />}
          onSelect={() => onWrap("conditional")}
          data-testid={`automation-editor-step-wrap-conditional-${path}`}
        >
          Wrap in condition
        </MenuItem>
        <MenuItem
          icon={<WrapIcon kind="loop" />}
          onSelect={() => onWrap("loop")}
          data-testid={`automation-editor-step-wrap-loop-${path}`}
        >
          Wrap in loop
        </MenuItem>
        <DuplicateMenuItem
          onSelect={later(onDuplicate)}
          testId={`automation-editor-step-duplicate-${path}`}
        />
        {/* No confirmation: the list offers Undo right away. */}
        <DeleteMenuItem
          label="Delete"
          onSelect={later(onDelete)}
          testId={`automation-editor-step-delete-${path}`}
        />
      </DropdownMenuContent>
    </DropdownMenuRoot>
  );
}

/** The glyph of the kind a step is wrapped in. */
function WrapIcon({ kind }: { kind: WrapKind }) {
  const Icon = stepKindIcon(kind);
  return <Icon size={ICON_SIZE.sm} />;
}
