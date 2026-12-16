### Fixed

- A file that an upload, a download or a copy between sessions creates now
  keeps the permission bits of its source, as `sftp` does: a private key or
  `.env` file at `0600` is no longer readable by other users once
  transferred, and a script keeps its execute bit. While the file is still
  arriving it is readable only by you. Replacing an existing file keeps that
  file's permissions, as before.
