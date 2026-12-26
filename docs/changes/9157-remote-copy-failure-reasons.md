### Fixed

- File transfers: a failed copy between two remote sessions (SFTP servers and
  containers) now says why in plain words and names the end that refused, like
  the other transfers, instead of showing the raw `SSH error: …` or
  `Docker error: …` text. A full disk on an SFTP destination, which the server
  reports only as `Failure`, is recognised as a full disk. Missing permission,
  a missing file and a full disk are no longer retried three times (#9157).
