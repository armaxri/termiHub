import { t } from "@/i18n/catalog";
import { useCallback, useEffect, useRef, useState } from "react";
import { Plus, RefreshCw } from "lucide-react";
import { useAppStore } from "@/store/appStore";
import {
  Button,
  ConfirmDeleteDialog,
  DeleteMenuItem,
  InlineRenameInput,
  MenuItem,
  RenameMenuItem,
  toast,
  type InlineRenameInputProps,
} from "@/components/ui";
import { useNamedCredentials } from "@/hooks/useNamedCredentials";
import { useFlatRovingNav, type FlatRovingItemProps } from "@/hooks/useFlatRovingNav";
import { useInlineRename } from "@/hooks/useInlineRename";
import {
  deleteNamedCredential,
  isNamedCredentialError,
  renameNamedCredential,
} from "@/services/namedCredentials";
import type { NamedCredential } from "@/types/generated/NamedCredential";
import type { NamedCredentialEntry } from "@/types/generated/NamedCredentialEntry";
import type { NamedCredentialUsage } from "@/types/generated/NamedCredentialUsage";
import { credentialStorageOffText } from "@/utils/credentialStorageCopy";
import {
  kindLabel,
  SharedCredentialDialog,
  type SharedCredentialDialogMode,
} from "./SharedCredentialDialog";
import "./CredentialVault.css";
import { SettingsSectionHeading } from "./SettingsSectionHeading";
import { CredentialListRow } from "./CredentialListRow";
import {
  SharedCredentialInUseDialog,
  type SharedCredentialInUse,
} from "./SharedCredentialInUseDialog";

import { ICON_SIZE } from "@/components/ui/iconSize";
import { deleteMessage, deleteTitle } from "@/utils/deleteWording";
import { settingAnchor, settingAnchorProps } from "./settingsAnchors";
/** "Used by 2 connections" / "Not used". */
export function usageSummary(usages: NamedCredentialUsage[]): string {
  if (usages.length === 0) return "Not used";
  return `Used by ${usages.length} connection${usages.length === 1 ? "" : "s"}`;
}

import { sharedCredentialNameError } from "./sharedCredentialName";

export { sharedCredentialNameError };

/** The in-use dialog's credential, and its row for focus on close. */
interface InUseShown extends SharedCredentialInUse {
  id: string;
}

/**
 * Settings ▸ Passwords section managing shared named credentials (#3557): one
 * password or key passphrase that many connections use and that is rotated in
 * one place. Deleting a credential that connections still use is refused up
 * front (#9755): Delete opens a dialog listing them, each a link to its
 * editor, and never a confirmation that would be refused.
 *
 * Its rows are a saved-item list like any other (#9688): F2 or the row menu's
 * Rename renames in place, the menu also changes the secret (a dialog, since
 * it asks for the secret) and deletes, and Delete on a row deletes. A delete
 * always asks and has no Undo: the secret cannot be put back. Should a
 * connection start to use the credential meanwhile, the backend's refusal
 * opens the same in-use dialog.
 */
export function SharedCredentialsSettings() {
  const credentialStoreStatus = useAppStore((s) => s.credentialStoreStatus);
  const requestUnlock = useAppStore((s) => s.requestUnlock);
  const { entries } = useNamedCredentials();
  const [dialog, setDialog] = useState<SharedCredentialDialogMode | null>(null);
  const [pendingDelete, setPendingDelete] = useState<NamedCredential | null>(null);
  const [inUse, setInUse] = useState<InUseShown | null>(null);
  // The row to focus once the in-use dialog is gone (#9755).
  const refocusRef = useRef<string | null>(null);
  const openConnectionEditorTab = useAppStore((s) => s.openConnectionEditorTab);

  const mode = credentialStoreStatus?.mode ?? "none";
  const status = credentialStoreStatus?.status;
  // With passwords not saved the section collapses to its heading and the
  // one storage-off line: no paragraph about a feature that cannot work (#5875).
  const storageOff = mode === "none";
  const unavailable =
    mode === "none"
      ? credentialStorageOffText("use shared credentials")
      : mode === "master_password" && status === "unavailable"
        ? "Set up a master password first."
        : null;

  const ensureUnlocked = useCallback(async (): Promise<boolean> => {
    if (mode === "master_password" && status === "locked") return await requestUnlock();
    return true;
  }, [mode, status, requestUnlock]);

  const open = useCallback(
    async (next: SharedCredentialDialogMode) => {
      if (await ensureUnlocked()) setDialog(next);
    },
    [ensureUnlocked]
  );

  // A credential in use is never offered a delete it would be refused: the
  // in-use dialog says who uses it, and needs no unlock to say so.
  const askDelete = useCallback(
    async ({ credential, usages }: NamedCredentialEntry) => {
      if (usages.length > 0) {
        setInUse({ id: credential.id, name: credential.name, usages });
        return;
      }
      if (await ensureUnlocked()) setPendingDelete(credential);
    },
    [ensureUnlocked]
  );

  const confirmDelete = useCallback(async () => {
    const credential = pendingDelete;
    if (!credential) return;
    setPendingDelete(null);
    try {
      await deleteNamedCredential(credential.id);
    } catch (err) {
      if (isNamedCredentialError(err) && err.kind === "inUse") {
        setInUse({ id: credential.id, name: credential.name, usages: err.usages });
        return;
      }
      toast.failure({ title: "Couldn't delete the credential", reason: err });
    }
  }, [pendingDelete]);

  // F2 and the row menu's Rename rename in place (#9688), as in every other
  // saved-item list. A name another credential has is refused under the field.
  const renaming = useInlineRename({
    rename: async (id, name) => {
      try {
        await renameNamedCredential(id, name);
      } catch (err) {
        toast.failure({
          title: "Couldn't rename the credential",
          reason: isNamedCredentialError(err) ? err.message : err,
        });
      }
    },
    validate: (id, name) => sharedCredentialNameError(entries, id, name),
    focusRow: (id) => nav.focusRow(entries.findIndex((e) => e.credential.id === id)),
  });
  const nav = useFlatRovingNav<NamedCredentialEntry, HTMLLIElement>(
    entries,
    (e) => e.credential.name,
    // A credential has nothing to open: its actions are in its menu.
    () => {},
    {
      onRename: (e) => renaming.start(e.credential.id),
      onDelete: (e) => void askDelete(e),
    }
  );

  const closeInUse = useCallback(() => {
    refocusRef.current = inUse?.id ?? null;
    setInUse(null);
  }, [inUse]);

  const openUser = useCallback(
    (usage: NamedCredentialUsage) => {
      // A remote agent's own editor opens by its id too (#9617).
      setInUse(null);
      openConnectionEditorTab(usage.ownerId);
    },
    [openConnectionEditorTab]
  );

  // Focus goes back to the row once the dialog has gone, not while its focus
  // trap still holds.
  useEffect(() => {
    const id = refocusRef.current;
    if (inUse !== null || id === null) return;
    refocusRef.current = null;
    const index = entries.findIndex((e) => e.credential.id === id);
    if (index >= 0) nav.focusRow(index);
  }, [inUse, entries, nav]);

  return (
    <div
      {...settingAnchorProps(settingAnchor("sharedCredentials"))}
      className="settings-panel__section"
      data-testid="shared-credentials"
      data-collapsed={storageOff ? "true" : undefined}
    >
      {/* The list's add action sits beside its title, like every settings list's
          (#8056). With no store creating cannot work, so the line below replaces it (#5685). */}
      <div className="settings-panel__section-header">
        <SettingsSectionHeading>Shared credentials</SettingsSectionHeading>
        {!storageOff && (
          <div className="settings-panel__section-actions">
            <Button
              variant="secondary"
              size="sm"
              icon={<Plus size={ICON_SIZE.sm} />}
              disabled={unavailable !== null}
              onClick={() => void open({ kind: "create" })}
              data-testid="shared-credentials-create"
            >
              New shared credential…
            </Button>
          </div>
        )}
      </div>
      {!storageOff && (
        <p className="settings-panel__description" data-testid="shared-credentials-description">
          A password or key passphrase that several connections use. Change it here once and every
          connection that uses it picks up the new secret. Choose one in a connection&apos;s
          Authentication settings.
        </p>
      )}
      {unavailable && (
        <p className="settings-panel__description" data-testid="shared-credentials-unavailable">
          {unavailable}
        </p>
      )}
      {entries.length > 0 && (
        <ul
          role="tree"
          aria-label="Shared credentials"
          className="shared-credentials__list"
          data-testid="shared-credentials-list"
          onKeyDown={nav.onKeyDown}
        >
          {entries.map((entry, index) => (
            <SharedCredentialRow
              key={entry.credential.id}
              entry={entry}
              rotateDisabledReason={unavailable}
              rowProps={nav.getItemProps(index)}
              rename={renaming.fieldFor(entry.credential.id, entry.credential.name)}
              onRename={() => renaming.start(entry.credential.id)}
              onRotate={() => void open({ kind: "rotate", credential: entry.credential })}
              onDelete={() => void askDelete(entry)}
            />
          ))}
        </ul>
      )}
      <SharedCredentialDialog mode={dialog} entries={entries} onClose={() => setDialog(null)} />
      {/* The shared delete confirmation (#9688). It always asks and offers no
          Undo: a deleted secret cannot be put back. */}
      <ConfirmDeleteDialog
        open={pendingDelete !== null}
        title={pendingDelete ? deleteTitle("credential", pendingDelete.name) : ""}
        message={deleteMessage([t("savedPasswords.shared.removeDetail")], false)}
        onConfirm={() => void confirmDelete()}
        onCancel={() => setPendingDelete(null)}
      />
      <SharedCredentialInUseDialog inUse={inUse} onOpenUser={openUser} onClose={closeInUse} />
    </div>
  );
}

interface SharedCredentialRowProps {
  entry: NamedCredentialEntry;
  /** Why "Change secret…" is off (no store to save it in), or `null`. */
  rotateDisabledReason: string | null;
  /** The list's roving-focus props for this row (ref included). */
  rowProps: FlatRovingItemProps<HTMLLIElement>;
  /** The inline rename field while the row is being renamed. */
  rename?: InlineRenameInputProps;
  onRename: () => void;
  onRotate: () => void;
  onDelete: () => void;
}

/**
 * One shared credential: name, kind and usage, and the shared row menu
 * (#9688) with Rename (F2), Change secret… and Delete… (Delete), on
 * right-click, its "…" button and Shift+F10.
 */
function SharedCredentialRow({
  entry,
  rotateDisabledReason,
  rowProps,
  rename,
  onRename,
  onRotate,
  onDelete,
}: SharedCredentialRowProps) {
  const { credential, usages } = entry;
  const meta = `${kindLabel(credential.kind)} · ${usageSummary(usages)}`;
  const items = (
    <>
      <RenameMenuItem
        onSelect={onRename}
        testId={`shared-credential-menu-rename-${credential.id}`}
      />
      <MenuItem
        icon={<RefreshCw size={ICON_SIZE.sm} />}
        onSelect={onRotate}
        disabledReason={rotateDisabledReason}
        data-testid={`shared-credential-rotate-${credential.id}`}
      >
        {t("savedPasswords.shared.rotateItem")}
      </MenuItem>
      <DeleteMenuItem onSelect={onDelete} testId={`shared-credential-delete-${credential.id}`} />
    </>
  );
  return (
    <CredentialListRow
      rowProps={rowProps}
      testId={`shared-credential-${credential.id}`}
      name={credential.name}
      meta={meta}
      metaTitle={usages.map((u) => u.ownerName).join(", ") || undefined}
      items={items}
      editing={
        rename && (
          <InlineRenameInput {...rename} testId={`shared-credential-rename-${credential.id}`} />
        )
      }
    />
  );
}
