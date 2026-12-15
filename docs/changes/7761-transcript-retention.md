### Added

- Session transcripts in the default `sessions` folder are cleaned up automatically (#7761):
  transcripts older than 30 days are deleted, and the oldest ones once the folder passes 1 GB.
  Both limits are under **Settings → Terminal → Session transcripts**. A transcript that is still
  being written is never deleted, and a file at a path you chose yourself is never touched.
- The **Log session output** menu entry and connection option now say that a transcript holds
  everything the session prints.

<!-- system-test-gap: #7761 the sweep is file-system logic with an injected clock and folder; covered by the core session_log retention unit tests -->
