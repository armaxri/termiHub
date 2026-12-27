### Fixed

- Remote agents: the **Log level** and **Verbose protocol tracing** settings on the agent
  editor's **Agent** page are back and now take effect (#9473). The agent applies them when it
  connects and at once when they change while it is connected; a `RUST_LOG` set on the agent
  host still wins. Verbose protocol tracing logs every message between termiHub and the agent
  with passwords, passphrases, keys and tokens removed, and the agent's debug log no longer
  records the password of a new connection.
