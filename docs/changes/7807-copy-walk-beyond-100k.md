### Changed

- Folder copies, pastes and moves between this computer and a session, or between two sessions,
  now walk up to 1,000,000 entries in total instead of stopping at 100,000 (#7807). A folder
  listed in pages is counted page by page, so a server that lists without end still stops at the
  bound. Past 10,000 entries, one notification shows how many items the copy has found so far.

<!-- system-test-gap: #7807 a 120k-entry remote folder needs a fixture; covered by vitest paged copy-walk and folder-paste tests of 120,000 entries and an endless-paging bound test -->
