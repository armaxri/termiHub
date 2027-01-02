### Fixed

- Editor: a file that isn't UTF-8 (UTF-16 or Windows-1252) now names the one way
  to keep your edits. Its notice, the toolbar and the encoding menu offer
  **Save a UTF-8 copy…**, and Save a copy says the copy is written as UTF-8
  while the original keeps its encoding. Before, the editor said the file
  couldn't be converted while Save a copy silently wrote UTF-8. The encoding
  menu no longer lists "Reopen with another encoding", which could never be
  used, and an unsaved scratch buffer's menu says saving writes UTF-8 instead
  of "read from the file" (#10305).
