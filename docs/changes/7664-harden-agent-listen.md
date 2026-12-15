### Security

- Agent: the `--listen` TCP mode now binds only to a loopback address unless
  `--listen-insecure-remote` is given, and warns loudly when it is (#7664). A client that never
  authenticates can no longer keep a valid client waiting, a newly authenticated client replaces
  a stale one, and TCP keepalive drops a client that vanished without closing the connection.
