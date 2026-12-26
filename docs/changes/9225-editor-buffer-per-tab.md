### Fixed

- File editor: two open files with the same name no longer share one buffer (#9225). Before,
  the second tab showed the first file's text, an edit appeared in both tabs, and Save wrote one
  file's text into the other, for remote files onto another host. Every editor tab now has its
  own buffer, and closing one tab no longer breaks another tab with the same file name.
