### Fixed

- Backup & restore: a backup now records the system it was made on. Keyboard shortcuts
  restored from a Mac backup on Windows or Linux convert <kbd>Cmd</kbd> to <kbd>Ctrl</kbd>
  (and the reverse on a Mac) instead of binding the Win or Super key (#8935). They pass the
  same checks as **Import shortcuts**: unknown actions, keys termiHub refuses and keys
  another action has are skipped, and one notice after the restart lists what was
  converted or skipped. The restore preview says so beforehand. Older backups without the
  field still restore; their shortcuts that use <kbd>Cmd</kbd> on Windows or Linux are
  pointed out.
