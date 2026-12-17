### Added

- File browser: a folder with more than 50,000 entries opens again. Over SFTP and on
  agent-hosted connections, the sidebar shows the first 50,000 entries with "Showing the first
  50,000 entries. More are available." and a **Load more** button that appends the next part
  (#7747). Copying such a folder, and the transfer view's panes, now list it in full instead of
  failing with "too many entries".

<!-- system-test-gap: #7747 a 100k-entry remote folder needs a fixture; covered by vitest load-more and paged copy-walk tests and a Rust test paging a 120k-entry agent folder through the command -->
