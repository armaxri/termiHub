import { useState, useEffect } from "react";
import { Modal, Button, Input } from "@/components/ui";
import { isImeComposing } from "@/utils/imeComposition";

interface RenameDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  currentTitle: string;
  /** What an empty name saves: the tab's automatic title (#7929). */
  emptyTitle: string;
  onRename: (newTitle: string) => void;
}

/**
 * Dialog for renaming the zoomed tab, which has no tab strip to rename it in
 * place (#7929). Everywhere else a tab renames inline. Clearing the name
 * restores the tab's automatic title.
 */
export function RenameDialog({
  open,
  onOpenChange,
  currentTitle,
  emptyTitle,
  onRename,
}: RenameDialogProps) {
  const [title, setTitle] = useState(currentTitle);

  useEffect(() => {
    if (open) {
      setTitle(currentTitle);
    }
  }, [open, currentTitle]);

  const handleSubmit = () => {
    const trimmed = title.trim() || emptyTitle.trim();
    if (trimmed) onRename(trimmed);
    onOpenChange(false);
  };

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title="Rename tab"
      footer={
        <>
          <Button
            variant="secondary"
            onClick={() => onOpenChange(false)}
            data-testid="rename-dialog-cancel"
          >
            Cancel
          </Button>
          <Button variant="primary" onClick={handleSubmit} data-testid="rename-dialog-apply">
            Rename
          </Button>
        </>
      }
    >
      <Input
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        onKeyDown={(e) => {
          if (isImeComposing(e)) return;
          if (e.key === "Enter") handleSubmit();
        }}
        placeholder={emptyTitle}
        aria-label="Tab name"
        autoFocus
        data-testid="rename-dialog-input"
      />
    </Modal>
  );
}
