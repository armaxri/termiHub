### Fixed

- Remote agents: replacing a file on an agent's host and then cancelling the
  upload (or losing the connection) no longer leaves the file half written.
  The upload now writes a hidden partial next to the file and swaps it in only
  once every byte has arrived, keeping the original's permissions, as uploads
  over SFTP already do. The same holds for a copy from another session onto an
  agent's host. An agent that has not been updated yet, a linked or
  write-protected file, and a session the agent opens to another machine
  (SSH, Docker, WSL, FTP) still write in place, and Cancel warns about it
  (#7361).
