### Fixed

- Startup recovery dialog: its first sentence now matches the files listed
  under it. It no longer says "corrupt and repaired, backup saved" above a file
  that was reset to defaults, a feature that is unavailable, or a backup
  restore that failed. A file that was backed up shows where the backup is,
  with **Show in folder**. A feature that is off until termiHub restarts
  offers **Restart termiHub**, which asks first like every other restart. A
  failed restore is labelled "Backup restore", and the newer-version section
  says its summary once instead of twice (#9370).
