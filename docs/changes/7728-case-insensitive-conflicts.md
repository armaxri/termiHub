### Fixed

- File transfers: on macOS and Windows, copying or downloading `Readme.md` into a folder that
  holds `README.md` now asks before replacing it, instead of replacing it silently. In a folder
  copy, two items whose names differ only in case (`Makefile`, `makefile`) no longer overwrite
  each other: the second is skipped and listed in the transfer summary. A file name that is not
  valid text (UTF-8) on its system is skipped and reported instead of being copied, renamed or
  deleted under a garbled name that could point at another file (#7728).
