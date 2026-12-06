import { useState, useCallback } from "react";
import { ITEM_DESCRIPTION_MAX_LENGTH, normalizeItemDescription } from "@/utils/itemDescription";
import { Modal, Button, Input, RadioGroup } from "@/components/ui";

/** id linking the footer submit Button to the body <form> (they render in separate Modal regions). */
const FORM_ID = "save-workspace-form";

/** id of the hint explaining why "Save as new" is disabled (#6523). */
const NEW_NAME_HINT_ID = "save-workspace-new-name-hint";

export type SaveWorkspaceScope = "all" | "active";

interface SaveWorkspaceDialogProps {
  /** Number of live tab groups — shows scope selector when > 1. */
  tabGroupCount: number;
  /** Name of the currently active tab group (shown in "active only" label). */
  activeGroupName: string;
  onSave: (name: string, scope: SaveWorkspaceScope, description?: string) => void | Promise<void>;
  /**
   * Name of the active workspace (#6523). With `onUpdate`, the footer offers
   * "Update <name>" beside "Save as new", so a changed layout can go back into
   * it instead of becoming a near-duplicate.
   */
  updateName?: string;
  /** Save the open layout back into the active workspace. */
  onUpdate?: () => void | Promise<void>;
  onCancel: () => void;
}

export function SaveWorkspaceDialog({
  tabGroupCount,
  activeGroupName,
  onSave,
  updateName,
  onUpdate,
  onCancel,
}: SaveWorkspaceDialogProps) {
  const canUpdate = updateName !== undefined && onUpdate !== undefined;
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [scope, setScope] = useState<SaveWorkspaceScope>("all");

  const showScopeSelector = tabGroupCount > 1;
  const hasName = name.trim() !== "";
  // With an active workspace and no new name yet, "Update" is the one action
  // that works, so it carries the primary emphasis and a hint says why
  // "Save as new" is disabled. Typing a name hands the emphasis back.
  const updateIsPrimary = canUpdate && !hasName;
  const showNewNameHint = canUpdate && !hasName;

  // The single action for both entry points. Returning onSave's promise lets the
  // submit Button drive its async pending affordance on BOTH Enter and click
  // (the Button's native-submit bridge); the empty-name gate is the disabled
  // prop, so this never runs while invalid.
  const handleSave = useCallback((): void | Promise<void> => {
    return onSave(
      name.trim(),
      showScopeSelector ? scope : "all",
      normalizeItemDescription(description)
    );
  }, [name, description, scope, showScopeSelector, onSave]);

  return (
    <Modal
      open
      onOpenChange={(isOpen) => !isOpen && onCancel()}
      title="Save current layout as workspace"
      data-testid="save-workspace-dialog"
      footer={
        <>
          <Button variant="secondary" onClick={onCancel}>
            Cancel
          </Button>
          {canUpdate && (
            <Button
              variant={updateIsPrimary ? "primary" : "secondary"}
              onClick={onUpdate}
              errorToast={false}
              data-testid="save-workspace-update"
            >
              {`Update "${updateName}"`}
            </Button>
          )}
          <Button
            type="submit"
            form={FORM_ID}
            variant={updateIsPrimary ? "secondary" : "primary"}
            disabled={!hasName}
            aria-describedby={showNewNameHint ? NEW_NAME_HINT_ID : undefined}
            onClick={handleSave}
            errorToast={false}
            data-testid="save-workspace-confirm"
          >
            {canUpdate ? "Save as new" : "Save"}
          </Button>
        </>
      }
    >
      <form id={FORM_ID} className="save-workspace-dialog__form" data-testid="save-workspace-form">
        <div className="save-workspace-dialog__field">
          <label htmlFor="ws-save-name">Name</label>
          <Input
            id="ws-save-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Workspace name"
            autoFocus
            data-testid="save-workspace-name"
            aria-describedby={showNewNameHint ? NEW_NAME_HINT_ID : undefined}
          />
          {showNewNameHint && (
            <span
              id={NEW_NAME_HINT_ID}
              className="ui-field__hint"
              data-testid="save-workspace-new-name-hint"
            >
              Enter a new name to save a copy
            </span>
          )}
        </div>

        <div className="save-workspace-dialog__field">
          <label htmlFor="ws-save-desc">Description</label>
          <Input
            id="ws-save-desc"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            maxLength={ITEM_DESCRIPTION_MAX_LENGTH}
            placeholder="What this workspace is for"
            data-testid="save-workspace-description"
          />
        </div>

        {showScopeSelector && (
          <div className="save-workspace-dialog__field" data-testid="save-workspace-scope">
            {/* A radio group's name, not a field label: it labels the group via
                aria-labelledby (#6155). */}
            <span id="ws-save-scope-label" className="save-workspace-dialog__field-label">
              Capture
            </span>
            <RadioGroup
              className="save-workspace-dialog__radio-group"
              value={scope}
              onValueChange={(v) => setScope(v as SaveWorkspaceScope)}
              aria-labelledby="ws-save-scope-label"
              options={[
                {
                  value: "all",
                  label: `All tab groups (${tabGroupCount})`,
                  "data-testid": "save-workspace-scope-all",
                },
                {
                  value: "active",
                  label: `Active group only (${activeGroupName})`,
                  "data-testid": "save-workspace-scope-active",
                },
              ]}
            />
          </div>
        )}
      </form>
    </Modal>
  );
}
