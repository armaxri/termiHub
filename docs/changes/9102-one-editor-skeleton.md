### Changed

- Connection editor: every connection type now uses the same groups in the same order (#9102):
  **Connection** (host and port, serial port, container, shell or WSL distribution),
  **Authentication**, the jump host, the type's own options, then the collapsed **Advanced**
  group and, where the type has one, the collapsed **Proxy** group. Telnet's "Login" group is now
  **Authentication** with a **Method** select, and its connect timeout, auto-reconnect and
  terminal type moved into **Advanced**. FTP's TLS mode sits with the host and port, its options
  read **FTP options**, and its timeout reads **Connect timeout (s)** in **Advanced**. Serial,
  RDP and VNC keep their connect timeout and auto-reconnect in **Advanced** too. Saved
  connections load unchanged: only the groups moved, no setting was renamed.
