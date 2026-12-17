### Fixed

- File browser: a folder or file whose name is not valid UTF-8 is now shown by
  its name (undecodable bytes as `�`) everywhere, not by an internal
  `raw:…` code: a bookmark of such a folder is named after it, and its path
  shows in the bookmarks menu and the Manage dialog; the "Opening …" screen
  of a restored editor tab, the interrupted-paste notice and the paste and
  move messages name it the same way; log lines no longer carry it (#7867).
