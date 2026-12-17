### Added

- File browser: a file or folder whose name is not valid text (UTF-8) can now be opened, edited,
  copied, cut, pasted, moved and downloaded (a folder too) on this computer and through an agent
  (not on Windows), and a folder of such a name can be browsed into. termiHub acts on the item by
  its exact name, keeps that name on a copy, and never touches another item whose name looks the
  same. Copying its path, opening it in another app and sharing it still need a name that is
  valid text (#7842).

<!-- system-test: tests/system/tests/test_file_browser_undecodable_name.py -->
