/**
 * The icons of moving data in and out of termiHub (#6249, files-2), one pair
 * for the whole app, seen from the user's side:
 *
 * - {@link ImportIcon} (an arrow down into a tray): import, restore a backup.
 *   Data comes in.
 * - {@link ExportIcon} (an arrow up out of a tray): export, back up. Data goes
 *   out.
 *
 * The pair was used the other way round (upload for import), which read as
 * reversed. Saving a file ("Save to file", "Download") keeps its own glyphs.
 */
export { Download as ImportIcon, Upload as ExportIcon } from "lucide-react";
