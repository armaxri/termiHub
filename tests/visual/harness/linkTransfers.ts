/**
 * Transfers of a dropped connection for the visual checks (#9176, after
 * #9131): an attempt that lost its connection and is retried, and a transfer
 * parked until its session reconnects. A plain module, so the browser mock and
 * the Node specs share it.
 */

const STAMP = 1_790_000_000_000;

/** The retried attempt's file name. */
export const RETRYING_NAME = "nightly-build.tar.gz";

/** The parked transfer's file name. */
export const WAITING_NAME = "release-notes.pdf";

/**
 * The two rows, in the `transfers` region's `queue` shape, for the session
 * `sessionId`.
 */
export function linkTransfers(sessionId: string): Record<string, unknown> {
  return {
    "visual-link-retrying": {
      id: "visual-link-retrying",
      sessionId,
      direction: "upload",
      name: RETRYING_NAME,
      path: `/srv/app/${RETRYING_NAME}`,
      state: "active",
      transferred: 31_457_280,
      totalBytes: 73_400_320,
      percent: 43,
      speedBytesPerSec: null,
      etaSeconds: null,
      error: "Connection reset by peer",
      errorCode: "connection_lost",
      attempt: 1,
      maxAttempts: 3,
      updatedAt: STAMP,
    },
    "visual-link-waiting": {
      id: "visual-link-waiting",
      sessionId,
      direction: "download",
      name: WAITING_NAME,
      path: `/srv/app/${WAITING_NAME}`,
      state: "paused",
      transferred: 524_288,
      totalBytes: 2_097_152,
      percent: 25,
      speedBytesPerSec: null,
      etaSeconds: null,
      error: "Waiting for the connection to come back",
      errorCode: "connection_lost",
      updatedAt: STAMP,
    },
  };
}
