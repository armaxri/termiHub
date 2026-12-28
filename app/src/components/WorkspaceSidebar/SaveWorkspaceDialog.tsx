import { useState, useCallback, useRef } from "react";
import { ITEM_DESCRIPTION_MAX_LENGTH, normalizeItemDescription } from "@/utils/itemDescription";
import {
  Modal,
  Button,
  Field,
  Input,
  InlineStatus,
  ModalFootStatus,
  RadioGroup,
} from "@/components/ui";
import { StillNeededMessage } from "@/components/ui/StillNeededMessage";
import type { StillNeededField } from "@/components/ui/stillNeeded";
import { t, tf } from "@/i18n/catalog";
import { quoteName } from "@/utils/joinWords";

/** id linking the footer submit Button to the body <form> (they render in separate Modal regions). */
const FORM_ID = "save-workspace-form";

/** id of the footer line saying what Save still needs (#9802). */
const STILL_NEEDED_ID = "save-workspace-still-needed";

/** id of the warning under Name while it is an existing workspace's (#9802). */
const NAME_TAKEN_ID = "save-workspace-name-taken";

/** What the footer names while no name is typed (#9802). */
const MISSING_NAME: readonly StillNeededField[] = [
  { key: "name", label: t("server.editor.missing.name") },
];

export type SaveWorkspaceScope = "all" | "active";

/**
 * What the dialog offers (#9417). `"new"` saves a new workspace only: the
 * toolbar's "Save as new workspace" opens it, so it never offers Update.
 * `"new-or-update"` also offers Update of the active workspace, for the routes
 * that want both (the launch confirm's "Save layout first…").
 */
export type SaveWorkspaceMode = "new" | "new-or-update";

interface SaveWorkspaceDialogProps {
  /** What the dialog offers; defaults to `"new-or-update"` (#9417). */
  mode?: SaveWorkspaceMode;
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
  /**
   * The active workspace's saved description (#6558). Pre-fills Description
   * while Update is offered, so the field shows what Update will keep.
   */
  updateDescription?: string;
  /**
   * Save the open layout back into the active workspace, with the Capture
   * choice and the Description as shown in the dialog (#6558).
   */
  onUpdate?: (scope: SaveWorkspaceScope, description?: string) => void | Promise<void>;
  /**
   * Whether `name` is an existing workspace's (#9802), by the one workspace
   * name rule. While it is, a warning under Name says Save will ask to replace
   * it, so the Overwrite confirm is no surprise.
   */
  nameTaken?: (name: string) => boolean;
  onCancel: () => void;
}

export function SaveWorkspaceDialog({
  mode = "new-or-update",
  tabGroupCount,
  activeGroupName,
  onSave,
  updateName,
  updateDescription,
  onUpdate,
  nameTaken,
  onCancel,
}: SaveWorkspaceDialogProps) {
  // "Save as new" never offers Update, nor the active workspace's description
  // (#9417): a new workspace starts with empty fields.
  const canUpdate = mode === "new-or-update" && updateName !== undefined && onUpdate !== undefined;
  const [name, setName] = useState("");
  const [description, setDescription] = useState(canUpdate ? (updateDescription ?? "") : "");
  const [scope, setScope] = useState<SaveWorkspaceScope>("all");
  const nameRef = useRef<HTMLInputElement>(null);

  const showScopeSelector = tabGroupCount > 1;
  const hasName = name.trim() !== "";
  // Save (as new) is the one primary and the one submit button, so Enter only
  // ever saves a new workspace, and only once a name is typed (#9417). Update
  // overwrites the active workspace's saved layout, so it takes an explicit
  // click. Without a name the footer says what is still needed, in both modes,
  // as every other editor does (#9802).
  const taken = hasName && nameTaken !== undefined && nameTaken(name);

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

  // Update applies the same Description and Capture fields as Save as new
  // (#6558), so nothing the user typed is silently dropped.
  const handleUpdate = useCallback((): void | Promise<void> => {
    return onUpdate?.(showScopeSelector ? scope : "all", normalizeItemDescription(description));
  }, [onUpdate, description, scope, showScopeSelector]);

  return (
    <Modal
      open
      onOpenChange={(isOpen) => !isOpen && onCancel()}
      title={mode === "new" ? "Save as new workspace" : "Save current layout as workspace"}
      data-testid="save-workspace-dialog"
      footer={
        <>
          {!hasName && (
            <ModalFootStatus>
              <InlineStatus
                kind="info"
                id={STILL_NEEDED_ID}
                testId="save-workspace-still-needed"
                message={
                  <StillNeededMessage
                    fields={MISSING_NAME}
                    onGoToField={() => nameRef.current?.focus()}
                    testIdPrefix="save-workspace-still-needed-"
                  />
                }
              />
            </ModalFootStatus>
          )}
          <Button variant="secondary" onClick={onCancel}>
            Cancel
          </Button>
          {canUpdate && (
            // A plain button, never the form's submit: Enter must not
            // overwrite the active workspace (#9417).
            <Button
              type="button"
              variant="secondary"
              onClick={handleUpdate}
              errorToast={false}
              data-testid="save-workspace-update"
            >
              {`Update ${quoteName(updateName)}`}
            </Button>
          )}
          <Button
            type="submit"
            form={FORM_ID}
            variant="primary"
            disabled={!hasName}
            aria-describedby={hasName ? undefined : STILL_NEEDED_ID}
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
        <Field
          label="Name"
          htmlFor="ws-save-name"
          hint={taken ? tf("workspace.save.nameTaken", { name: name.trim() }) : undefined}
          hintVariant="warning"
          hintId={NAME_TAKEN_ID}
          hintTestId="save-workspace-name-taken"
        >
          <Input
            ref={nameRef}
            id="ws-save-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Workspace name"
            autoFocus
            data-testid="save-workspace-name"
            aria-describedby={taken ? NAME_TAKEN_ID : undefined}
          />
        </Field>

        <Field label="Description" htmlFor="ws-save-desc">
          <Input
            id="ws-save-desc"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            maxLength={ITEM_DESCRIPTION_MAX_LENGTH}
            placeholder="What this workspace is for"
            data-testid="save-workspace-description"
          />
        </Field>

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
