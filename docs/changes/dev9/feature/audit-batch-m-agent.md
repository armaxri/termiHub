### Fixed

- Remote agents: a slow file operation on an agent, such as reading a large
  file or listing a huge folder, no longer holds up the rest of that agent.
  Other file-browser panes, the saved-connections tree, tunnels, services and
  the health check keep answering while it runs. Operations on the same
  connection's files still happen in the order you started them (#7365).
