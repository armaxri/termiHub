### Fixed

- File transfers: downloading several selected files, uploading several picked
  files, or dropping several files from Finder/Explorer onto a session now
  queues every file at once, as one row in the Transfers panel. Cancel on that
  row, or Cancel all, stops the files that have not started yet too; pausing
  one file no longer holds back the others, and the files still waiting are
  there again after a relaunch. Before, the files ran one after another, so a
  Cancel only stopped the current file and the next one started (#9402).
- Transfer view: cancelling one item of a multi-item copy now ends the copy
  quietly instead of showing a red "Couldn't copy" toast with Continue (#9402).
