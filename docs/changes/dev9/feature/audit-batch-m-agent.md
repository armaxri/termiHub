### Fixed

- Remote agents: a slow file operation on an agent, such as reading a large
  file or listing a huge folder, no longer holds up the rest of that agent.
  Other file-browser panes, the saved-connections tree, tunnels, services and
  the health check keep answering while it runs. Operations on the same
  connection's files still happen in the order you started them (#7365).
- Remote agents: replacing a file in an SSH session that runs on an agent and
  then cancelling the upload (or losing the connection) no longer leaves the
  file half written. Such an upload now writes a hidden partial next to the
  file and swaps it in only once every byte has arrived, as uploads to the
  agent's own host and direct SFTP uploads already do. Docker, WSL and FTP
  sessions on an agent, and SSH sessions that were opened before the agent was
  updated, still write in place, and Cancel warns about it (#7370).
