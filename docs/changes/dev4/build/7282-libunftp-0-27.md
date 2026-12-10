### Fixed

- The embedded FTP server keeps serving a folder that holds a file with a
  modification time far outside the normal range: listings leave that time out
  and `MDTM` answers with an error, instead of the session failing (#7282).
