### Fixed

- Files and transfer panes: a new file or folder and a renamed entry now become the selected,
  focused row and scroll into view once the folder lists them, so they no longer drop out of
  sight in a long folder. After a rename, focus follows the entry to its new sorted place, so
  the next F2, Delete or Enter acts on it rather than on the row that took its old slot. A
  rename that fails keeps focus on the original row (#8931).
