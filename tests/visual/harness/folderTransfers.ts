/**
 * A folder copy in the Transfers panel for the visual checks (#9133): an
 * upload of `site/` that has landed some files, runs one, waits with others
 * and failed one, beside a file copied on its own. The copy planned its walk
 * (#9215): 20 files of 2 MB, of which five have started. A plain module, so
 * the browser mock and the Node spec share it.
 */

const STAMP = 1_790_000_000_000;
const GROUP = {
  id: "visual-folder-site",
  name: "site",
  destination: "/srv/www/site",
  totalFiles: 20,
  totalBytes: 40_000_000,
};

/** One file of the folder copy. */
function file(name: string, fields: Record<string, unknown>): [string, unknown] {
  const id = `visual-folder-${name}`;
  return [
    id,
    {
      id,
      sessionId: "visual-sftp-1",
      direction: "upload",
      name,
      path: `/srv/www/site/${name}`,
      transferred: 0,
      totalBytes: 2_000_000,
      percent: 0,
      speedBytesPerSec: null,
      etaSeconds: null,
      group: GROUP,
      updatedAt: STAMP,
      ...fields,
    },
  ];
}

/** Rows by transfer id, in the `transfers` region's `queue` shape. */
export const FOLDER_TRANSFERS: Record<string, unknown> = Object.fromEntries([
  file("index.html", { state: "completed", transferred: 2_000_000, percent: 100 }),
  file("about.html", { state: "completed", transferred: 2_000_000, percent: 100 }),
  file("config.yml", {
    state: "failed",
    transferred: 0,
    error: "Permission denied (os error 13)",
    errorCode: "permission_denied",
    errorSide: "remote",
    updatedAt: STAMP + 1,
  }),
  file("app.js", {
    state: "active",
    transferred: 800_000,
    percent: 40,
    speedBytesPerSec: 400_000,
    etaSeconds: 3,
  }),
  file("styles.css", { state: "queued" }),
  [
    "visual-folder-solo",
    {
      id: "visual-folder-solo",
      sessionId: "visual-sftp-1",
      direction: "download",
      name: "backup.tar.gz",
      path: "/var/backups/backup.tar.gz",
      state: "active",
      transferred: 10_000_000,
      totalBytes: 40_000_000,
      percent: 25,
      speedBytesPerSec: 1_000_000,
      etaSeconds: 30,
      updatedAt: STAMP,
    },
  ],
]);

const GB = 1024 ** 3;
const MB = 1024 ** 2;
const VIDEOS = {
  id: "visual-folder-videos",
  name: "videos",
  destination: "/srv/media/videos",
  totalFiles: 3,
  totalBytes: 6 * GB,
};

/** One large transfer for the Cancel and Remove confirms (#10186). */
function large(id: string, fields: Record<string, unknown>): [string, unknown] {
  return [
    id,
    {
      id,
      sessionId: "visual-sftp-1",
      direction: "upload",
      transferred: 0,
      totalBytes: 2 * GB,
      percent: 0,
      speedBytesPerSec: null,
      etaSeconds: null,
      updatedAt: STAMP,
      ...fields,
    },
  ];
}

/**
 * Transfers whose Cancel and Remove ask first (#9200, #9742): a folder upload
 * of three large videos that has copied well over 100 MB, a large download
 * running on its own, and a failed download that keeps a 312 MB partial.
 */
export const LARGE_TRANSFERS: Record<string, unknown> = Object.fromEntries([
  large("visual-large-intro", {
    name: "intro.mp4",
    path: "/srv/media/videos/intro.mp4",
    group: VIDEOS,
    state: "active",
    transferred: 1200 * MB,
    percent: 59,
    speedBytesPerSec: 12 * MB,
    etaSeconds: 70,
  }),
  large("visual-large-talk", {
    name: "talk.mp4",
    path: "/srv/media/videos/talk.mp4",
    group: VIDEOS,
    state: "active",
    transferred: 400 * MB,
    percent: 20,
    speedBytesPerSec: 8 * MB,
    etaSeconds: 206,
  }),
  large("visual-large-outro", {
    name: "outro.mp4",
    path: "/srv/media/videos/outro.mp4",
    group: VIDEOS,
    state: "queued",
  }),
  large("visual-large-iso", {
    direction: "download",
    name: "ubuntu-24.04-desktop-amd64.iso",
    path: "/home/visual/Downloads/ubuntu-24.04-desktop-amd64.iso",
    totalBytes: 6 * GB,
    state: "active",
    transferred: 1536 * MB,
    percent: 25,
    speedBytesPerSec: 20 * MB,
    etaSeconds: 230,
  }),
  large("visual-large-dataset", {
    direction: "download",
    name: "dataset-2026.tar",
    path: "/home/visual/Downloads/dataset-2026.tar",
    state: "failed",
    transferred: 312 * MB,
    percent: 15,
    error: "Connection reset by peer (os error 54)",
    errorCode: "connection_lost",
    errorSide: "remote",
    updatedAt: STAMP + 1,
  }),
]);
