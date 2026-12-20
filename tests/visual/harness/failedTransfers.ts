/**
 * Failed Transfers rows for the visual checks (#6543, after #6522): a short,
 * transient reason, and a long permanent one that is cut at two lines and
 * carries the "Retry won't help" hint. A plain module, so the browser mock,
 * the gallery and the Node spec share it.
 */

const STAMP = 1_790_000_000_000;

/** The long, permanent reason's row id (its reason is cut, with a tooltip). */
export const LONG_REASON_ID = "visual-transfer-long";

/** Rows by transfer id, in the `transfers` region's `queue` shape. */
export const FAILED_TRANSFERS: Record<string, unknown> = {
  "visual-transfer-short": {
    id: "visual-transfer-short",
    sessionId: "visual-sftp-1",
    direction: "upload",
    name: "deploy.tar.gz",
    path: "/srv/releases/deploy.tar.gz",
    state: "failed",
    transferred: 18_874_368,
    totalBytes: 52_428_800,
    percent: 36,
    speedBytesPerSec: null,
    etaSeconds: null,
    error: "Connection reset by peer",
    attempt: 3,
    maxAttempts: 3,
    updatedAt: STAMP,
  },
  [LONG_REASON_ID]: {
    id: LONG_REASON_ID,
    sessionId: "visual-sftp-1",
    direction: "download",
    name: "quarterly-report-for-the-frankfurt-datacenter-2026-final.pdf",
    path: "/var/www/vhosts/example.com/releases/2026-11-13T00-41-12Z/public/reports/quarterly-report-for-the-frankfurt-datacenter-2026-final.pdf",
    state: "failed",
    transferred: 0,
    totalBytes: 482_113,
    percent: 0,
    speedBytesPerSec: null,
    etaSeconds: null,
    error:
      "Permission denied (os error 13) while opening /Users/visual/Library/Mobile Documents/com~apple~CloudDocs/Shared with the Frankfurt operations team/Quarterly reports/2026/Q4/quarterly-report-for-the-frankfurt-datacenter-2026-final.pdf for writing on this computer: the folder belongs to another user and is read-only for you",
    updatedAt: STAMP,
  },
  "visual-transfer-active": {
    id: "visual-transfer-active",
    sessionId: "visual-sftp-1",
    direction: "upload",
    name: "assets.zip",
    path: "/srv/releases/assets.zip",
    state: "active",
    transferred: 7_340_032,
    totalBytes: 20_971_520,
    percent: 35,
    speedBytesPerSec: 1_572_864,
    etaSeconds: 9,
    updatedAt: STAMP,
  },
};

/**
 * A transfer the user cancelled, for the gallery only (#8316): its bar is
 * neutral, not the failure red, and it has no failure glyph.
 */
export const CANCELLED_TRANSFER: Record<string, unknown> = {
  id: "visual-transfer-cancelled",
  sessionId: "visual-sftp-1",
  direction: "upload",
  name: "backup.tar",
  path: "/srv/backups/backup.tar",
  state: "cancelled",
  transferred: 10_485_760,
  totalBytes: 41_943_040,
  percent: 25,
  speedBytesPerSec: null,
  etaSeconds: null,
  updatedAt: STAMP,
};
