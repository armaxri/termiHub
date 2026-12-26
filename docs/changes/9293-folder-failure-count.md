### Fixed

- File transfers: a file that fails inside a folder copy that is still running
  now counts as a failure in the Transfers panel header, the status-bar item and
  the file browser's transfer line ("2 active · 1 failed"), instead of hiding
  until the whole folder finishes (#9293).
