### Fixed

- Transfer view: the remote side's **Remote connection** picker now names each
  session as its tab does, so two sessions of one connection read `web-01` and
  `web-01 (2)` instead of two identical rows, shows the connection's type icon,
  and names the account and host each one browses below it. A remote desktop
  whose file transfer is ready is listed too, by its route (for example
  `desk.example · SFTP`), so you no longer need a second connection to the same
  host to copy files to it (#9290).
