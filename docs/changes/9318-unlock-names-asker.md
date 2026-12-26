### Fixed

- The unlock dialog now says what asked for it when it was not a connect. A
  file server or SSH tunnel whose start needed a saved password, its row's
  **Unlock** step, and a background read for a saved connection or agent each
  name the item ("Unlock to start the file server “share” with its saved
  password."), and the file server or tunnel starts again by itself once the
  passwords are unlocked. A background read that belongs to nothing termiHub
  can name says "A background task needs a saved password." (#9318).
