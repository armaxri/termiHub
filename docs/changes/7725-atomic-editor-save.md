### Fixed

- Saving a file in the editor no longer risks a truncated file. On the local
  host, an agent's host, SFTP, Docker and WSL the new contents are written to a
  hidden file beside the original and moved over it in one step, keeping the
  file's permissions and, where allowed, its owner. A dropped connection, a
  full disk or a crash during the save now leaves the old file as it was.
  Symbolic links, hard-linked files and folders that refuse the hidden file
  are still written in place, and FTP saves still write in place (#7725).
