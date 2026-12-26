### Changed

- File browser and transfer view: the "Upload and replace?" question now says
  when the server can only write the file in place, before you confirm: "This
  server can't swap files safely; if the upload stops, report.pdf is left
  incomplete." That is the case on an FTP server whose rename does not replace
  files (known after the first upload to it), an SFTP server without
  `posix-rename@openssh.com`, a linked or hard-linked file, and an agent that
  has not been updated yet. Finding out changes nothing on the server; when
  it cannot tell, the question stays as it was (#9214).
