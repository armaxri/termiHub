### Changed

- Terminal connect screen: the "taking longer than usual" line now names what
  the connect waits on. SSH, Telnet and agent sessions name the host, Docker
  names the container runtime, and WSL says the distribution is starting. A
  local shell or serial port shows no such line, and none shows while a Docker
  image pull is still downloading (#8642).
- Terminal connect screen: while an agent session retries, the stop button says
  "Stop reconnecting", as the reconnect strip and the remote desktop screen do.
  A first connect still offers "Abort" (#8642).
