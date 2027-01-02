/**
 * Failed Transfers rows for the visual checks (#6543, after #6522): a short,
 * transient reason, and a long permanent one with a typed cause (#9130) that
 * carries the "Retry won't help" hint and the engine's words in its tooltip. A plain module, so the browser mock,
 * the gallery and the Node spec share it.
 */

const STAMP = 1_790_000_000_000;

/** The long, permanent reason's row id (its reason is cut, with a tooltip). */
export const LONG_REASON_ID = "visual-transfer-long";

/** The long download's destination on this computer (#10306). */
export const LONG_REASON_LOCAL_PATH =
  "/Users/visual/Library/Mobile Documents/com~apple~CloudDocs/Shared with the Frankfurt operations team/Quarterly reports/2026/Q4/quarterly-report-for-the-frankfurt-datacenter-2026-final.pdf";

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
    // Written in place (#7299): the row says the remote file may be left
    // partly written (#9135).
    inPlace: true,
    updatedAt: STAMP,
  },
  [LONG_REASON_ID]: {
    id: LONG_REASON_ID,
    sessionId: "visual-sftp-1",
    direction: "download",
    name: "quarterly-report-for-the-frankfurt-datacenter-2026-final.pdf",
    path: "/var/www/vhosts/example.com/releases/2026-11-13T00-41-12Z/public/reports/quarterly-report-for-the-frankfurt-datacenter-2026-final.pdf",
    // Where it was being saved on this computer (#10306): the row's folder
    // column shows this folder, the one the failure is about.
    localPath: LONG_REASON_LOCAL_PATH,
    state: "failed",
    transferred: 0,
    totalBytes: 482_113,
    percent: 0,
    speedBytesPerSec: null,
    etaSeconds: null,
    error:
      "Permission denied (os error 13) while opening /Users/visual/Library/Mobile Documents/com~apple~CloudDocs/Shared with the Frankfurt operations team/Quarterly reports/2026/Q4/quarterly-report-for-the-frankfurt-datacenter-2026-final.pdf for writing on this computer: the folder belongs to another user and is read-only for you",
    // The engine's typed cause (#9130): the row words it plainly and keeps
    // the text above for its tooltip.
    errorCode: "permission_denied",
    errorSide: "local",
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

/**
 * A long queue for the column-grid check (#8473, #8474): 14 rows of every
 * state, names of one length, a user's pause, and one failed row that says
 * Retry won't help listed last in queue order.
 */
export const MANY_TRANSFERS: Record<string, unknown> = Object.fromEntries(
  (
    [
      ["active", 5],
      ["active", 10],
      ["paused", 25],
      ["queued", 15],
      ["queued", 20],
      ["queued", 0],
      ["queued", 0],
      ["queued", 0],
      ["completed", 100],
      ["completed", 100],
      ["completed", 100],
      ["cancelled", 40],
      ["completed", 100],
      ["failed", 60],
    ] as const
  ).map(([state, percent], i) => {
    const id = `visual-many-${i + 1}`;
    const name = `file-${i + 1}-${state}.bin`;
    const total = 20_000_000;
    return [
      id,
      {
        id,
        sessionId: "visual-sftp-1",
        direction: i % 3 === 2 ? "download" : "upload",
        name,
        path: `/srv/data/${name}`,
        state,
        transferred: Math.round((total * percent) / 100),
        totalBytes: total,
        percent,
        speedBytesPerSec: state === "active" ? 1_468_006 : null,
        etaSeconds: state === "active" ? 12 : null,
        ...(state === "failed" ? { error: "Permission denied (os error 13)" } : {}),
        updatedAt: STAMP,
      },
    ];
  })
);
