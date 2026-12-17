### Added

- File browser: a file or folder whose name is not valid text (UTF-8) on its system is now
  shown dimmed and in italics, with a warning sign. Its tooltip and its menu say why termiHub
  cannot act on it, and the actions that would act on it are disabled instead of failing or
  touching another file; only **Copy name** stays. This works for this computer and for
  remote agents (#7735).

<!-- system-test-gap: #7824 needs a name that is not valid UTF-8, which macOS refuses; covered by core listing tests on Linux CI and component tests -->
