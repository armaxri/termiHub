### Fixed

- File editor: a file that grows past 10 MiB outside the editor no longer bypasses the
  unsaved-changes checks. With unsaved edits it shows the usual changed-file banner with the new
  size (Compare, Reload, Keep my changes), and Save asks before overwriting it. Reload anyway
  is no longer the primary action, and the large-file view now leads with Download or Show in
  folder instead of Open anyway (#10111).
