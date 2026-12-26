### Fixed

- File transfers: the question for a folder copied onto a folder of the same
  name now says how many files inside will be replaced ("3 files with the
  same name will be replaced"), and with none it is a plain **Merge** instead
  of a red one. Moving or renaming a folder onto a folder of the same name
  now says it can't be done instead of offering a replace that then failed:
  on this computer, SFTP and FTP such a move neither merges nor replaces
  (#9154).
