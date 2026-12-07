### Fixed

- File browser errors in Docker, FTP, WSL and local sessions no longer say
  "Remote agent error". SFTP errors no longer repeat their prefix.
- A failed delete, rename, new folder or file, permission, owner or symlink
  change now says what failed and why, for example "Couldn't delete "a.txt":
  you don't have permission." The server's own words stay on the detail line.
- When the file is already gone, the error offers **Refresh**. A name that is
  already taken opens the replace / keep-both prompt.
