### Fixed

- Saving a file in the editor over FTP no longer risks a truncated file. Where
  the server can rename over a file and report and set its permissions, the new
  contents are written to a hidden file beside the original and moved over it
  in one step, keeping the file's permissions. Symbolic links, hard-linked
  files, files you may not write and servers without those commands are still
  written in place (#7740).
