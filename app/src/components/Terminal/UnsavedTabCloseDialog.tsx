import { ConfirmDialog } from "@/components/ui";
import { showEditorTab } from "@/utils/showEditorTab";
import { CloseLossList } from "./CloseLossList";
import { useCloseLossSaves } from "./useCloseLossSaves";
import { SavesIncompleteError } from "./closeLossSaveAll";

/** Props of {@link UnsavedTabCloseDialog}. */
export interface UnsavedTabCloseDialogProps {
  /** The dirty tab whose close waits for the answer. */
  tab: { id: string; title: string };
  /** Close the tab: after a save wrote, or to discard its changes. */
  onClose: (tabId: string) => void;
  /** Keep the tab open. */
  onCancel: () => void;
}

/**
 * The tab strip's close confirm for a dirty tab whose editor shows no prompt of
 * its own (see `routeDirtyTabClose`). It lists the tab in the shared loss list
 * (#9148), so it reads like every other close dialog, and offers "Save and
 * close" through the editor's own save beside the red "Discard changes". A save
 * that does not write keeps the dialog and the tab open. Mount it per tab.
 */
export function UnsavedTabCloseDialog({ tab, onClose, onCancel }: UnsavedTabCloseDialogProps) {
  const saves = useCloseLossSaves();
  const editors = saves.saved.has(tab.id) ? [] : [{ tabId: tab.id, title: tab.title }];

  const handleSaveAndClose = async () => {
    if (!(await saves.saveAll([tab.id]))) throw new SavesIncompleteError();
    onClose(tab.id);
  };

  return (
    <ConfirmDialog
      // While the editor's save asks its question, only that question shows (#9254).
      open={saves.asking === null}
      title="Unsaved changes"
      message="Closing loses what's marked below."
      confirmLabel="Save and close"
      confirmVariant="primary"
      confirmErrorToast={false}
      confirmDisabled={saves.busy}
      size="lg"
      alternateAction={{
        label: "Discard changes",
        variant: "danger",
        onClick: () => onClose(tab.id),
      }}
      data-testid="unsaved-editor-close-dialog"
      onConfirm={handleSaveAndClose}
      onCancel={onCancel}
    >
      <CloseLossList
        caption="If you close the tab:"
        sessions={[]}
        editors={editors}
        action="close"
        saves={saves}
        spaced
        onShowEditor={(tabId) => {
          onCancel();
          showEditorTab(tabId);
        }}
      />
    </ConfirmDialog>
  );
}
