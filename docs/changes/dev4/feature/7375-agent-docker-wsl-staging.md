### Fixed

- Remote agents: replacing a file in a Docker or WSL session that runs on an
  agent and then cancelling the upload (or losing the connection) no longer
  leaves the file half written. Such an upload now writes a hidden partial next
  to the file and swaps it in only once every byte has arrived, as SSH sessions
  on an agent already do. A symbolic link, a file with a second hard link, a
  folder that refuses the partial, and FTP sessions on an agent still write in
  place, and Cancel warns about it (#7375).
