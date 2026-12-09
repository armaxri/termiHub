### Changed

- Backup & restore: the trusted SSH host keys now take each key's type and
  trusted-on date along, so a restored key shows them in Settings ▸ Trusted
  hosts. Backups made earlier still restore; their keys show without these
  details (#6976).
