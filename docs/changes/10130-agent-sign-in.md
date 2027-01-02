### Fixed

- Remote agents: connecting an agent that signs in with a passphrase-protected
  key now asks for the passphrase, as the agent editor's Test and a direct SSH
  connection do. Before, Connect never asked and the row said the host had
  rejected the sign-in. A passphrase typed with Save ticked is kept as the
  agent's key passphrase, and a saved one that doesn't unlock the key is asked
  for again (#10130).
- Remote agents: a rejected sign-in now says which credential failed, in the
  same words as a terminal on that host ("Sign-in rejected", "Key not
  accepted", "Wrong passphrase", or the method the server refuses). After a
  rejected password or a wrong passphrase, the row, its Show error dialog and
  the agent's error tab lead with "Sign in again…", which asks again and
  connects (#10131).
