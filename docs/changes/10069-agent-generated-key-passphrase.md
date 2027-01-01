### Fixed

- Remote agents: a key made with "Generate new key…" in the agent's editor
  keeps its passphrase, as it does for an SSH connection. With "Save
  credentials" on, Save stores it; Test and Save and connect use it without
  asking for it again. An agent's saved key passphrase now reaches its sign-in
  instead of being asked for again (#10069).
