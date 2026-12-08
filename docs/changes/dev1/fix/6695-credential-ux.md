### Fixed

- Password storage chooser: dismissing it from a save box now reads "Not for
  this connection" instead of "Don't save this password", which sat one word
  from the app-wide "Don't save passwords" option (#6695).
- Settings ▸ Security no longer shows "Don't save passwords" selected before
  you have chosen where to keep passwords. No option is selected and a "Not
  chosen yet" line explains that the first save asks; picking "Don't save
  passwords" records the choice. The two passphrase prompts now match two
  visibly different settings (#6695).
- Restore backup: a greyed Restore says why ("Tick at least one thing to
  restore.") (#6695).
- An unavailable primary button (for example "Save and connect" while a field
  is missing) keeps a legible label on the Light and Solarized Light themes
  (#6695).
