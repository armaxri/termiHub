import { useRef } from "react";
import { Plus } from "lucide-react";
import {
  Button,
  DropdownMenuContent,
  DropdownMenuRoot,
  DropdownMenuTrigger,
  MenuGroup,
  MenuItem,
  MenuLabel,
  MenuSeparator,
  useModalPortalContainer,
} from "@/components/ui";
import { useExperimentalFeatures } from "@/hooks/useExperimentalFeatures";
import {
  offeredStepKinds,
  stepKindDescription,
  stepKindIcon,
  stepKindLabel,
  type AutomationStepKind,
} from "./stepMeta";

import { ICON_SIZE } from "@/components/ui/iconSize";
/** Props of {@link AddStepItems}. */
interface AddStepItemsProps {
  /** A step of the chosen kind was asked for. */
  onAdd: (kind: AutomationStepKind) => void;
  /** Path of the nested list it adds to, which holds no nested lists of its own. */
  nestedIn?: string;
  /** Path of the step it adds below; absent in the "Add step" menu. */
  below?: string;
}

/** The kinds a step can be, each with what it does: the everyday ones first. */
export function AddStepItems({ onAdd, nestedIn, below }: AddStepItemsProps) {
  const experimental = useExperimentalFeatures();
  const offered = offeredStepKinds(experimental, nestedIn !== undefined);
  const item = (kind: AutomationStepKind) => {
    const Icon = stepKindIcon(kind);
    return (
      <MenuItem
        key={kind}
        icon={<Icon size={ICON_SIZE.sm} />}
        hint={stepKindDescription(kind)}
        onSelect={() => onAdd(kind)}
        data-testid={
          below !== undefined
            ? `automation-editor-step-add-below-${below}-${kind}`
            : nestedIn !== undefined
              ? `automation-editor-add-substep-${nestedIn}-${kind}`
              : `automation-editor-add-step-${kind}`
        }
      >
        {stepKindLabel(kind)}
      </MenuItem>
    );
  };
  return (
    <>
      <MenuGroup>{offered.basic.map(item)}</MenuGroup>
      <MenuSeparator />
      <MenuGroup>
        {/* Sentence case, like the rest of the editor (#6249, editor-3). */}
        <MenuLabel className="automation-add-step__label">More</MenuLabel>
        {offered.more.map(item)}
      </MenuGroup>
    </>
  );
}

/** Props of {@link AddStepMenu}. */
export interface AddStepMenuProps {
  /** Path of the nested list it adds to; absent for the automation's own steps. */
  nestedIn?: string;
  /**
   * Add before the step at this index (a "+" between two rows) instead of
   * at the end. The keyboard has "Add step below" in the row's menu.
   */
  before?: number;
  /** Add a step of the chosen kind. */
  onAdd: (kind: AutomationStepKind) => void;
  /** The menu closed after adding: focus the new step instead of the button. */
  onAdded: () => void;
  /** Whether it is open, for a list that opens it from a row's menu (#8299). */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Opened by the row at this path's "Add step below…": its kinds are named for it. */
  below?: string;
  /**
   * It closed without adding: move the focus somewhere other than the "+" and
   * return `true`, or leave it to the "+" with `false`.
   */
  onDismissed?: () => boolean;
}

/**
 * The "Add step" menu: the everyday kinds first, the rest under "More" (#5818).
 * It portals into the dialog's content node: a modal dialog sets
 * `pointer-events: none` on the body, which leaves a menu there dead (#1868).
 */
export function AddStepMenu({
  nestedIn,
  before,
  onAdd,
  onAdded,
  open,
  onOpenChange,
  below,
  onDismissed,
}: AddStepMenuProps) {
  const portalContainer = useModalPortalContainer();
  const addedRef = useRef(false);
  const place = nestedIn === undefined ? "" : `-${nestedIn}`;
  const testIdBase =
    nestedIn === undefined
      ? "automation-editor-add-step"
      : `automation-editor-add-substep-${nestedIn}`;

  return (
    <DropdownMenuRoot open={open} onOpenChange={onOpenChange}>
      <DropdownMenuTrigger asChild>
        {before === undefined ? (
          <Button
            variant="secondary"
            size="sm"
            icon={<Plus size={ICON_SIZE.sm} />}
            data-testid={testIdBase}
          >
            Add step
          </Button>
        ) : (
          <button
            type="button"
            className="automation-steps__insert-button"
            tabIndex={-1}
            aria-label={`Add a step before step ${before + 1}`}
            data-testid={`automation-editor-insert-step${place}-${before}`}
          >
            <Plus size={ICON_SIZE.xs} aria-hidden="true" />
            <span className="automation-steps__insert-label">Add step here</span>
          </button>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent
        container={portalContainer}
        align="start"
        sideOffset={4}
        onCloseAutoFocus={(e) => {
          if (!addedRef.current) {
            if (onDismissed?.()) e.preventDefault();
            return;
          }
          addedRef.current = false;
          e.preventDefault();
          onAdded();
        }}
      >
        <AddStepItems
          nestedIn={nestedIn}
          below={below}
          onAdd={(kind) => {
            addedRef.current = true;
            onAdd(kind);
          }}
        />
      </DropdownMenuContent>
    </DropdownMenuRoot>
  );
}
