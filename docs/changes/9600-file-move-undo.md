### Added

- File browser and transfer view: a rename, and a move within one disk or one server (dragging
  onto a folder, **Cut** and **Paste**, **Move to…**), can now be undone. The notification offers
  **Undo**, and Ctrl/Cmd+Z in the focused file list undoes the last one. Undo never replaces
  anything: when an item has moved on or its old place is taken, it says why and does nothing
  (#9600).

<!-- system-test: tests/system/tests/test_file_browser_undo.py -->
