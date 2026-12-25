/**
 * The icons of moving data in and out of termiHub (#6249, files-2), one pair
 * for the whole app, seen from the user's side:
 *
 * - {@link ImportIcon} (an arrow down into a tray): import. Data comes in.
 *   Restoring a backup draws its own glyph, `MEANING_ICONS.restoreBackup`
 *   (#8537), so it never looks like Import beside it.
 * - {@link ExportIcon} (an arrow up out of a tray): export, back up. Data goes
 *   out.
 *
 * The pair was used the other way round (upload for import), which read as
 * reversed. Saving a file ("Save to file", "Download") keeps its own glyphs.
 */
export { Download as ImportIcon, Upload as ExportIcon } from "lucide-react";
