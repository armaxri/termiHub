### Fixed

- Backup: a restore that is interrupted at the next start (power loss, force
  quit) now finishes correctly. Plugins the backup added are no longer deleted
  when the restore resumes, and a crash while termiHub cleans up after a
  finished restore is no longer reported as a failed restore that put the
  previous credentials back (#7676).
