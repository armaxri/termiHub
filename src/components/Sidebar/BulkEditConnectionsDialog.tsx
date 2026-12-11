import { useMemo, useState } from "react";
import { Button, Field, Input, Modal, ModalClose, Select } from "@/components/ui";
import { IconColorField } from "@/components/ConnectionEditor/IconColorField";
import { applyBulkConnectionEdit } from "@/store/connectionBulkEdit";
import { useProjectedConnections } from "@/store/useProjectedConnections";
import type { SavedConnection } from "@/types/connection";
import {
  bulkEditState,
  hasBulkChanges,
  hasBulkSshFields,
  isCustomJumpHost,
  type BulkEditChanges,
  type SharedValue,
} from "@/utils/bulkEditConnections";
import { sshJumpHostOptions } from "@/utils/jumpHost";
import { bulkNamesList } from "./connectionSelection";
import { bulkEditLabel, useBulkEditRequest } from "./bulkEditRequest";
import "./BulkEditConnectionsDialog.css";

const FORM_ID = "bulk-edit-connections-form";
/** Select values for the jump host choices that are not a saved connection. */
const NO_JUMP_HOST = "__none__";
const KEEP_CUSTOM = "__custom__";
const MIXED = "(mixed)";

/**
 * The bulk edit dialog behind "Edit N connections…" (#7231): the username,
 * jump host and icon color of every selected connection at once. Mounted by
 * the connection tree; opened from its menu or the command palette.
 */
export function BulkEditConnectionsDialog() {
  const editIds = useBulkEditRequest((s) => s.editIds);
  const close = useBulkEditRequest((s) => s.close);
  const { connections } = useProjectedConnections();
  const targets = useMemo(() => {
    const ids = new Set(editIds ?? []);
    return connections.filter((c) => ids.has(c.id));
  }, [connections, editIds]);
  const open = editIds !== null && targets.length > 1;

  return (
    <Modal
      open={open}
      onOpenChange={(next) => {
        if (!next) close();
      }}
      title={bulkEditLabel(targets.length).replace("…", "")}
      description="Fields marked (mixed) differ between the connections and stay as they are unless you change them."
      data-testid="bulk-edit-dialog"
      footer={
        <>
          <ModalClose>
            <Button variant="secondary" data-testid="bulk-edit-cancel">
              Cancel
            </Button>
          </ModalClose>
          <Button type="submit" form={FORM_ID} variant="primary" data-testid="bulk-edit-save">
            Save
          </Button>
        </>
      }
    >
      {/* Keyed so each opening starts from the connections' current values. */}
      {open && (
        <BulkEditForm
          key={editIds.join("\n")}
          targets={targets}
          onSave={(changes) => {
            close();
            if (hasBulkChanges(changes)) {
              void applyBulkConnectionEdit(
                targets.map((c) => c.id),
                changes
              );
            }
          }}
        />
      )}
    </Modal>
  );
}

/** The field's label, marked when its values differ. */
function label(text: string, value: SharedValue | null, touched: boolean): string {
  return value?.mixed && !touched ? `${text} ${MIXED}` : text;
}

/**
 * Puts a touched (mixed) field back to untouched (#7328), beside its label:
 * the connections keep their own values, as the dialog's description says.
 * Only for a field that was (mixed); a shared one is retyped.
 */
function BackToMixed({ field, onReset }: { field: string; onReset: () => void }) {
  return (
    <Button
      variant="link"
      size="xs"
      className="bulk-edit__back-to-mixed"
      onClick={onReset}
      data-testid={`bulk-edit-reset-${field}`}
    >
      {`Back to ${MIXED}`}
    </Button>
  );
}

/** The form body; owns the draft so the dialog resets per opening. */
function BulkEditForm({
  targets,
  onSave,
}: {
  targets: SavedConnection[];
  onSave: (changes: BulkEditChanges) => void;
}) {
  const { connections, folders } = useProjectedConnections();
  const initial = useMemo(() => bulkEditState(targets), [targets]);
  // `undefined` = untouched: the field is left as each connection has it.
  const [username, setUsername] = useState<string | undefined>(undefined);
  const [jumpHost, setJumpHost] = useState<string | undefined>(undefined);
  const [iconColor, setIconColor] = useState<string | undefined>(undefined);
  const others = targets.filter((c) => !hasBulkSshFields(c));
  const sshCount = targets.length - others.length;
  const usernameError =
    username !== undefined && username.trim() === "" ? "Enter a username." : null;

  const jumpOptions = useMemo(() => {
    const saved = sshJumpHostOptions(connections, folders).map((o) => ({
      value: o.id,
      label: o.label,
      disabled: o.ambiguous,
    }));
    const keep =
      initial.jumpHost && !initial.jumpHost.mixed && isCustomJumpHost(initial.jumpHost.value)
        ? [{ value: KEEP_CUSTOM, label: "Set in each connection (keep)" }]
        : [];
    return [...keep, { value: NO_JUMP_HOST, label: "None (connect directly)" }, ...saved];
  }, [connections, folders, initial.jumpHost]);

  const sharedJump = initial.jumpHost && !initial.jumpHost.mixed ? initial.jumpHost.value : null;
  const jumpValue =
    jumpHost !== undefined
      ? jumpHost || NO_JUMP_HOST
      : sharedJump === null
        ? undefined
        : isCustomJumpHost(sharedJump)
          ? KEEP_CUSTOM
          : sharedJump || NO_JUMP_HOST;
  const sharedUsername = initial.username && !initial.username.mixed ? initial.username.value : "";
  const sharedColor = initial.iconColor.mixed ? undefined : initial.iconColor.value || undefined;

  const save = () => {
    if (usernameError) return;
    const changes: BulkEditChanges = {};
    if (username !== undefined) changes.username = username.trim();
    if (jumpHost !== undefined) changes.jumpHost = jumpHost;
    if (iconColor !== undefined) changes.iconColor = iconColor;
    onSave(changes);
  };

  return (
    <form
      id={FORM_ID}
      className="bulk-edit"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      {others.length > 0 && (
        <p className="bulk-edit__note" data-testid="bulk-edit-skip-note">
          {sshCount > 0
            ? `Username and jump host apply to the ${sshCount} SSH connection${sshCount === 1 ? "" : "s"} only. `
            : "None of these connections has a username or jump host. "}
          {`${bulkNamesList(others.map((c) => c.name))} ${others.length === 1 ? "keeps its" : "keep theirs"}; the icon color applies to all.`}
        </p>
      )}
      {initial.username && (
        <Field
          variant="settings"
          label={label("Username", initial.username, username !== undefined)}
          htmlFor="bulk-edit-username"
          error={usernameError ?? undefined}
          labelAccessory={
            initial.username.mixed && username !== undefined ? (
              <BackToMixed field="username" onReset={() => setUsername(undefined)} />
            ) : undefined
          }
        >
          <Input
            id="bulk-edit-username"
            value={username ?? sharedUsername}
            placeholder={initial.username.mixed ? MIXED : undefined}
            onChange={(e) => {
              const typed = e.target.value;
              // An emptied (mixed) field is untouched again (#7328): there is
              // no shared username an empty one could stand for.
              setUsername(initial.username?.mixed && typed.trim() === "" ? undefined : typed);
            }}
            error={Boolean(usernameError)}
            data-testid="bulk-edit-username"
          />
        </Field>
      )}
      {initial.jumpHost && (
        <Field
          variant="settings"
          label={label("Jump host", initial.jumpHost, jumpHost !== undefined)}
          htmlFor="bulk-edit-jump-host"
          labelAccessory={
            initial.jumpHost.mixed && jumpHost !== undefined ? (
              <BackToMixed field="jump-host" onReset={() => setJumpHost(undefined)} />
            ) : undefined
          }
        >
          <Select
            id="bulk-edit-jump-host"
            value={jumpValue}
            placeholder={MIXED}
            options={jumpOptions}
            matchTriggerWidth
            onChange={(value) => {
              if (value === KEEP_CUSTOM) setJumpHost(undefined);
              else setJumpHost(value === NO_JUMP_HOST ? "" : value);
            }}
            data-testid="bulk-edit-jump-host"
          />
        </Field>
      )}
      <IconColorField
        iconColor={iconColor ?? sharedColor}
        mixed={initial.iconColor.mixed && iconColor === undefined}
        onChange={(color) => setIconColor(color ?? "")}
        hint="Tints the connection icons in the sidebar and on tabs."
        labelAccessory={
          initial.iconColor.mixed && iconColor !== undefined ? (
            <BackToMixed field="icon-color" onReset={() => setIconColor(undefined)} />
          ) : undefined
        }
      />
    </form>
  );
}
