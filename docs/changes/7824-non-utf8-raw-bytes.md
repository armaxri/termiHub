### Added

- File browser: a file whose name is not valid text (UTF-8) can now be downloaded, renamed and
  deleted on this computer and through an agent (not on Windows). termiHub acts on the file by
  its exact name, never on another file whose name looks the same; renaming it to valid text
  makes every other action available again (#7824).

<!-- system-test: tests/system/tests/test_file_browser_undecodable_name.py -->
