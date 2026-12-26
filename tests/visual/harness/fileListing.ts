/**
 * A populated directory for the file browser and transfer view captures
 * (#6648): folders, a symlink, setuid/setgid/sticky modes, an ACL-marked mode
 * the permissions dialog cannot parse, read-only and long names, and 520 log
 * files so the list scrolls. A hidden folder and file (#7145) are listed by
 * default, with a dimmed name. A plain module so the Node spec can import it and
 * hand it to the mock through `answers`.
 */

import type { ByDesign } from "../captureKit";

const STAMP = "2026-11-30T09:15:00Z";

interface ListingRow {
  name: string;
  dir?: boolean;
  size?: number;
  permissions: string | null;
  symlinkTarget?: string;
}

/** The named rows the captures act on. */
export const LISTING_NAMES = {
  /** setuid + setgid + execute for all: `-rwsr-sr-x`. */
  setuid: "deploy-helper",
  /** A shared drop folder with setgid and sticky bits: `drwxrwsr-t`. */
  sticky: "shared-uploads",
  /** An ACL-marked mode (`+`) the dialog cannot parse into bits. */
  acl: "acl-protected.conf",
  symlink: "current",
  long: "a-very-long-release-archive-name-that-cannot-fit-the-sidebar-2026-12-07.tar.gz",
  notes: "notes.md",
  report: "report.pdf",
  /** A hidden folder and file, shown dimmed by default (#7145). */
  hiddenDir: ".config",
  hiddenFile: ".bashrc",
} as const;

/**
 * The symlink's target gives its room to the link's name (#6661): in the
 * default sidebar `releases/2026.12.1` keeps its last segment and only a few
 * letters of its folder, and names itself in full in the tooltip. Every
 * sidebar capture of this listing shows it, so it is the listing's by-design cut.
 */
export const LINK_TARGET_CUT: ByDesign = {
  kind: "truncated-text",
  match: /^span\.ui-truncate__head "releases\/" — /,
  why: "a symlink's target is cut first so its name stays whole; the tooltip names it",
};

const NAMED: ListingRow[] = [
  { name: LISTING_NAMES.hiddenDir, dir: true, permissions: "drwx------" },
  { name: "projects", dir: true, permissions: "drwxr-xr-x" },
  { name: "releases", dir: true, permissions: "drwxr-xr-x" },
  { name: LISTING_NAMES.sticky, dir: true, permissions: "drwxrwsr-t" },
  {
    name: LISTING_NAMES.symlink,
    dir: true,
    permissions: "drwxr-xr-x",
    symlinkTarget: "releases/2026.12.1",
  },
  { name: LISTING_NAMES.long, size: 734_003_200, permissions: "-rw-r--r--" },
  { name: LISTING_NAMES.setuid, size: 18_432, permissions: "-rwsr-sr-x" },
  { name: LISTING_NAMES.acl, size: 2_048, permissions: "-rw-r-----+" },
  { name: LISTING_NAMES.notes, size: 1_834, permissions: "-rw-r--r--" },
  { name: LISTING_NAMES.report, size: 482_113, permissions: "-r--r--r--" },
  { name: LISTING_NAMES.hiddenFile, size: 3_771, permissions: "-rw-r--r--" },
];

const LOGS: ListingRow[] = Array.from({ length: 520 }, (_, i) => ({
  name: `service-${String(i + 1).padStart(4, "0")}.log`,
  size: 4_096 + i * 37,
  permissions: "-rw-r--r--",
}));

/** `dir`'s listing as `local_list_dir` / `session_list_files` send it. */
export function listingIn(dir: string) {
  return [...NAMED, ...LOGS].map((row) => ({
    name: row.name,
    path: `${dir}/${row.name}`,
    isDirectory: row.dir ?? false,
    size: row.size ?? 0,
    modified: STAMP,
    permissions: row.permissions,
    writable: row.permissions === null ? null : row.permissions.includes("w"),
    isSymlink: row.symlinkTarget !== undefined,
    symlinkTarget: row.symlinkTarget ?? null,
    // Who owns it, as a local Unix listing reports it (#8318).
    owner: { uid: 1001, gid: 20, user: "arne", group: "staff" },
  }));
}
