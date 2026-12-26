### Fixed

- File transfers: removing a failed download, or clearing finished rows,
  now also deletes the hidden partial file the download kept for Retry.
  Before, only the row went away and the partial stayed on disk, so a disk
  that had filled up stayed full. A failed download's row says how much it
  keeps to resume and that Remove discards it (#9135).
- File transfers: a failed upload to a server that can't replace a file in
  one step says the remote file may be left partly written (#9135).
- File transfers: an SFTP transfer whose size is known checks free space
  first: on this computer for a download, on the server for an upload where
  the server reports it. A transfer that can't fit fails at once as "disk
  full" with both sizes, instead of near the end (#9135).
