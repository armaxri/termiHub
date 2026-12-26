### Fixed

- File transfers: a failed transfer now says why in plain words and names the
  end that refused, the way the file browser words a failed file operation
  ("Couldn't save “report.pdf” on this computer: you don't have permission.").
  The server's own text (`SSH error: …`, `os error 13`, the long path) moves to
  the tooltip. A full disk on an SFTP server, which the server reports only as
  `Failure`, is recognised as a full disk, as are FTP's 452/552 replies.
  Missing permission, a missing path and a full disk are no longer retried
  three times before the row fails (#9130).
