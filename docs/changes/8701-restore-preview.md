### Fixed

- Restore backup: a part with nothing new now starts unticked and says
  "nothing new". When the ticked parts would change nothing, termiHub no longer
  restarts for a restore that does nothing. Restore stays off and says why.
- Restore backup: the preview has a Back button. It returns to the file step
  and keeps the file and passphrase.
- Restore backup: "2 differ" now opens to name the items that differ, so
  "Keep mine" or "Use backup" is no longer a blind choice (#8701).
