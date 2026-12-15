/**
 * Display helpers for the local drive menu (#7185): Windows has no common
 * filesystem root, so the local file browser lists the logical drives
 * (`C:`, `D:`, a USB stick, a mapped network share) for the user to switch to.
 */
import type { DriveKind } from "@/types/generated/DriveKind";
import type { LocalDrive } from "@/types/generated/LocalDrive";

/** What Explorer calls a drive of each kind when it has no volume label. */
const KIND_NAMES: Record<DriveKind, string> = {
  fixed: "Local Disk",
  removable: "Removable Disk",
  network: "Network Drive",
  optical: "CD/DVD Drive",
  ramDisk: "RAM Disk",
  unknown: "Drive",
};

/** The generic name of a drive kind ("Local Disk", "Network Drive"). */
export function driveKindName(kind: DriveKind): string {
  return KIND_NAMES[kind];
}

/**
 * A drive's menu text the way Explorer's "This PC" shows it: the volume label
 * and the letter, `Windows (C:)`, or the kind's name when there is no label,
 * `Network Drive (Z:)`.
 */
export function driveMenuLabel(drive: LocalDrive): string {
  const name = drive.label?.trim() || driveKindName(drive.kind);
  return `${name} (${drive.letter})`;
}

/**
 * The drive letter (`C:`, uppercase) a local path is on, or `null` for a UNC
 * share (`//wsl$/Ubuntu`) and any path without one.
 */
export function pathDriveLetter(path: string): string | null {
  const match = /^([A-Za-z]:)(?:[\\/]|$)/.exec(path);
  return match ? match[1].toUpperCase() : null;
}
