### Changed

- An agent's teardown actions now say what they do. "Disconnect (detach)" is **Disconnect**, with
  the line "Background sessions keep running." "Shutdown (stop remote)" is **Shut down agent…**
  and asks first everywhere — the agent row's "…" menu, its context menu and Open connections —
  in one shared confirm that counts the open tabs that end, the tunnels and services that stop,
  and the background sessions that keep running and reattach on the next connect
  ([#7123](https://github.com/armaxri/termiHub/issues/7123)).

### Fixed

- Shutting down an agent no longer reports "N sessions stopped": background sessions keep
  running on the host. The toast now names the agent and says which background sessions keep
  running, and there is no toast when nothing kept running
  ([#7123](https://github.com/armaxri/termiHub/issues/7123)).
