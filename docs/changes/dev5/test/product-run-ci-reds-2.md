### Fixed

- File transfers: a download that is finished before termiHub records where
  it was saved now still offers "Open in File Manager" (worded per platform)
  beside the file browser's transfer line. The late record was dropped once
  the transfer had ended, so the action never showed (#7310).
