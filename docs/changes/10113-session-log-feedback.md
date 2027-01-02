### Fixed

- Session logging no longer fails silently or contradicts itself. A log started on connect that
  cannot start now says why and offers Retry. Stopping a log whose writes failed says "with output
  missing from HH:MM" as a warning, not a green "Saved". The start, failure and stop notices of
  one log replace each other instead of stacking. **Show in folder** is always the notice's link,
  and the write-failure notice offers **Stop logging**.
- Logs started from the toolbar or tab menu follow the connection's **Timestamp each line**
  (off by default) instead of always adding timestamps. The option now shows even when
  **Log session output** is off.
- **Settings → Terminal → Session transcripts** shows the transcripts folder's path and no longer
  mentions choosing a file yourself.
