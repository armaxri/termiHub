### Added

- Transfers: every transfer row has a row menu, in the Transfers panel and in Open
  connections. Right-click the row, press Shift+F10, or use the "…" that shows on hover. It
  repeats the row's Pause, Resume, Retry and Cancel or Remove from list, and adds Reveal in
  file browser for a finished upload (the remote folder opens with the file selected), the
  system file manager for a finished download, Copy error for a failure, and Copy source path
  and Copy destination path (#10183).

<!-- system-test: tests/system/tests/test_transfer_queue.py -->
