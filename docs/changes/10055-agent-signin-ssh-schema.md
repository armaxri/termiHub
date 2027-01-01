### Fixed

- Remote agents: the editor's sign-in now matches an SSH connection's. It
  says "Method", starts on SSH key, lists the methods in the same order, says
  what a blank key path does and offers "Install on server…". "Save
  credentials" now shows for key sign-in too, so an encrypted key's
  passphrase can be saved. Agents saved with a password keep it (#10055).
