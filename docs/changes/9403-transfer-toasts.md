### Fixed

- File transfers: a queued upload or download no longer shows a "Downloading …"
  spinner toast for its whole run. Its row in the Transfers panel shows the
  progress and the Cancel button. A multi-file download no longer stacks one
  spinner toast for each file (#9403).
- File transfers: a folder copy or a copy of several files now reports once,
  when it is done: "Downloaded 40 files to ~/Downloads", or "Couldn't upload 12
  files to /srv/app" with **Retry failed** and **Show transfers**. Before, every
  file raised its own success or failure toast (#9403).
- Screen readers: a finished transfer whose toast is left out because the file
  browser's transfer summary already shows it is now announced, for example
  "report.pdf downloaded" (#9403).
