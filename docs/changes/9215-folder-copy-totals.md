### Changed

- Transfers: a folder copy's row knows how many files and bytes the whole
  copy holds from its first file on. It reads "38 of 212 files" instead of
  counting up as each file starts, and its bar grows steadily against the
  whole folder. If the folder can't be counted, the row counts the files it
  has started, as before. A copy whose every file landed reads "done" even
  when a file disappeared from the source while it ran (#9215).
