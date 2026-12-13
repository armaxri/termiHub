### Fixed

- An unplugged serial device now leads its reconnect strip with the reason, in two lines:
  "Waiting for ttyUSB0. It is not present on this computer" (or on the named remote agent), and
  termiHub reopens it when you plug it back in. The agent-reconnect sentence no longer appears
  when only the device went away (#7454).
- The "Agent installed" strip no longer says "Scrollback is kept." (#7454).
