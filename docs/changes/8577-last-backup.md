### Added

- Backup: Settings → Backup & restore says when this computer last saved a backup and to which
  file, or "Never backed up", and the line updates right after **Back up…** (#8577). Restoring an
  older backup does not change it, and backups do not carry it.

<!-- system-test: tests/system/tests/test_backup_restore.py -->

### Changed

- Backup: failures in Restore backup, Back up, the kept safety copy, Export diagnostics and the
  restore notice show the same failure mark as every other failure line, and the notice after a
  restore uses the success mark (#8577).
