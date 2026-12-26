/**
 * Names the filesystem the Disk reading describes (#9209). Remote hosts report
 * `df -Pk /` and the local collector `/` (`/System/Volumes/Data` on macOS,
 * `C:\` on Windows), so "Disk 91%" alone hid that a full `/var` or `/home`
 * volume is not counted. Older agents send no mount; their reading is `/`.
 */

/** The macOS data volume, where a Mac's user data really lives. */
const MAC_DATA_VOLUME = "/System/Volumes/Data";

/** A short name for `mount`: `/`, `Data` (macOS), `C:` (Windows) or the path. */
export function diskMountName(mount: string | null | undefined): string {
  const trimmed = mount?.trim();
  if (!trimmed) return "/";
  if (trimmed === MAC_DATA_VOLUME) return "Data";
  const drive = /^([A-Za-z]:)[\\/]?$/.exec(trimmed);
  if (drive) return drive[1].toUpperCase();
  return trimmed;
}

/** The Disk label naming its filesystem: `"Disk (/)"`, `"Disk (Data)"`, `"Disk (C:)"`. */
export function diskLabel(mount: string | null | undefined): string {
  return `Disk (${diskMountName(mount)})`;
}
