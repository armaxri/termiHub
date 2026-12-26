import { useMemo } from "react";
import { Button, Modal } from "@/components/ui";
import type { PickFolder, PickItem } from "@/utils/exportPick";
import { ExportPicker, type PickNoun } from "./ExportPicker";
import { useExportPick } from "./useExportPick";

/** Props of {@link ExportPickerDialog}. */
export interface ExportPickerDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** "Export automations". */
  title: string;
  /** A line above the list: what the file holds and what it does not. */
  description?: string;
  items: readonly PickItem[];
  folders?: readonly PickFolder[];
  includes?: (id: string) => readonly string[];
  noun: PickNoun;
  /** Ids ticked when the dialog opens; everything when absent (see {@link useExportPick}). */
  initiallyTicked?: readonly string[];
  /**
   * Write the file: `null` for the whole list, else the ticked ids in list
   * order. The dialog closes first; the save dialog follows.
   */
  onExport: (picked: string[] | null) => void;
  /** Prefix of the dialog's test ids. */
  testIdPrefix: string;
}

/**
 * The dialog of a Settings export (#8203): {@link ExportPicker} with Export and
 * Cancel. Used by the automation, workspace and theme exports; the connection export
 * embeds the same picker in its own dialog, beside the credentials choice.
 */
export function ExportPickerDialog({
  open,
  onOpenChange,
  title,
  description,
  items,
  folders,
  includes,
  noun,
  initiallyTicked,
  onExport,
  testIdPrefix,
}: ExportPickerDialogProps) {
  const ids = useMemo(() => items.map((i) => i.id), [items]);
  const { selected, setSelected, picked } = useExportPick(ids, open, initiallyTicked);
  const count = picked?.length ?? ids.length;

  const handleExport = () => {
    onOpenChange(false);
    onExport(picked);
  };

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title={<span data-testid={`${testIdPrefix}-title`}>{title}</span>}
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            variant="primary"
            onClick={handleExport}
            disabled={count === 0}
            data-testid={`${testIdPrefix}-submit`}
          >
            Export
          </Button>
        </>
      }
    >
      {description && <p className="export-picker__description">{description}</p>}
      <ExportPicker
        items={items}
        folders={folders}
        selected={selected}
        onChange={setSelected}
        includes={includes}
        noun={noun}
        testIdPrefix={`${testIdPrefix}-picker`}
      />
    </Modal>
  );
}
