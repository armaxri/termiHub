### Fixed

- File browser: copying a file or folder whose name is not valid text (UTF-8) from one session
  to another now keeps its exact name when the destination can hold it: an SSH (SFTP) server,
  an agent host, or an SSH session on an updated agent. Onto FTP or Docker it is still skipped
  and listed, as before (#7946).
