### Added

- File browser: a file or folder whose name is not valid text (UTF-8) on its system is now
  shown dimmed and in italics, with a warning sign. Its tooltip and its menu say why termiHub
  cannot act on it, and the actions that would act on it are disabled instead of failing or
  touching another file; only **Copy name** stays. This works for this computer and for
  remote agents (#7735).

<!-- system-test: tests/system/tests/test_file_browser_undecodable_name.py -->
