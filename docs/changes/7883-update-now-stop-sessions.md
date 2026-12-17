### Fixed

- Agent updates: an update that waits for sessions which may never close (a running job, a
  detached shell, a session another termiHub holds) now has a way forward (#7883). The update
  strip and the waiting strip offer **Stop sessions and update now…**. It asks first, says how
  many sessions end and lists each with who holds it, then ends them and runs the update.
- The waiting strip says what the update waits for, such as "Waits for 2 sessions (1
  unattached, 1 in another termiHub).", and the count opens **Running sessions…**.
