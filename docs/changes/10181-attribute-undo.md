### Fixed

- File browser and transfer view: **Change permissions** and **Change owner** can now be undone
  like a rename. The notification offers **Undo**, and Ctrl/Cmd+Z in the focused file list
  undoes the last one, setting the old mode or the old user and group back. When the file is gone
  or was changed again since, Undo says why and changes nothing (#10181).
