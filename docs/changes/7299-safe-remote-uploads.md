### Fixed

- Replacing a file on an SFTP or FTP server and then cancelling the upload (or
  losing the connection) no longer destroys the original. The upload now writes
  a hidden partial next to the file and swaps it in only once every byte has
  arrived, keeping the original's permissions. The same holds for a copy
  between two servers onto an SFTP destination.
- Where a server cannot swap a file in one step (no `posix-rename`, a linked
  file, an FTP server that won't rename over a file, Docker or agent-hosted
  sessions), the upload still writes in place, and the Cancel button now warns
  that the remote file may be left partly written. Cancelling never deletes a
  file that was already there.
