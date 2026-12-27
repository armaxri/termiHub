import { tf } from "@/i18n/catalog";

/** A transfer row control, see `TransferControls`. */
export type TransferControlAction = "pause" | "resume" | "cancel" | "retry" | "remove";

/** What a transfer row control acts on. */
export interface TransferControlTarget {
  /** The file's name, or the folder's name for a folder row (#9133). */
  name: string;
  /** A folder row: its controls name the folder ("Cancel folder site"). */
  folder?: boolean;
}

/** The row's name as its controls say it: "report.pdf", or "folder site". */
function spoken({ name, folder = false }: TransferControlTarget): string {
  return folder ? `folder ${name}` : name;
}

/**
 * The accessible name of a transfer row control (#9404): it names the file it
 * acts on, so tabbing through a list of rows says which one each button stops
 * ("Pause report.pdf", "Cancel folder site", "Remove report.pdf from the
 * list"). Every transfer surface uses it — the Transfers panel, the remote
 * desktop's Files popover and Open connections — so the same control says the
 * same thing everywhere. Tooltips stay the short verb.
 */
export function transferControlLabel(
  action: TransferControlAction,
  target: TransferControlTarget
): string {
  const name = spoken(target);
  switch (action) {
    case "pause":
      return `Pause ${name}`;
    case "resume":
      return `Resume ${name}`;
    case "cancel":
      return `Cancel ${name}`;
    case "retry":
      return `Retry ${name}`;
    case "remove":
      return `Remove ${name} from the list`;
  }
}

/**
 * Cancel's name for a transfer that writes its remote file in place (#7299):
 * it names the file and says what a cancel may leave behind.
 */
export function transferCancelInPlaceLabel(target: TransferControlTarget): string {
  return tf("transfer.cancel.inPlace.label", { name: spoken(target) });
}

/**
 * The reveal control's name (#5834) with the file in it: the platform's
 * wording ("Reveal in Finder", "Show in File Explorer") with the name after its
 * verb — "Reveal report.pdf in Finder".
 */
export function transferRevealLabel(platformLabel: string, target: TransferControlTarget): string {
  const cut = platformLabel.indexOf(" ");
  const name = spoken(target);
  if (cut < 0) return `${platformLabel} ${name}`;
  return `${platformLabel.slice(0, cut)} ${name}${platformLabel.slice(cut)}`;
}
