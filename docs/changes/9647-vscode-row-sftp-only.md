### Fixed

- File browser: **Open in VS Code** is offered for a remote file only on an SSH (SFTP) session,
  the one kind of session that can open it, as in the transfer view. On an agent, FTP or Docker
  session the row, which did nothing there, no longer appears (#9647).
