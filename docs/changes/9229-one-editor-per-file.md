### Fixed

- File editor: opening a file that is already open in another tab group or window goes to its
  editor tab instead of opening a second, independent editor (#9229). Before, the two editors held
  separate edits, and saving one made the other report the file as changed on disk. A remote file
  is the same file only on the same host or session.
