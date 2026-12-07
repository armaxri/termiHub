### Added

- Settings ▸ Backup & restore ▸ Stored data lists what termiHub keeps on this
  computer (session and network tool history, remembered SSH host keys and RDP
  certificates, imported workspace confirmations, saved passwords and the
  skipped update), with a count and one way to remove each. Each action asks
  first, naming what goes, and shows its result in place (#6814).
- "Delete all saved passwords" works while the credential store is unlocked.
  The store and its master password stay (#6814).
- "Reset all settings to defaults" keeps connections, saved passwords,
  automations and imported confirmations, and offers "Back up first" (#6814).
