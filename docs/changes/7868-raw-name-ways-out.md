### Fixed

- File browser: renaming an item whose name is not valid UTF-8 starts on a
  suggested valid name (each `�` as `_`) and says why; submitting the shown
  name no longer closes the editor without a word. Copying such an item onto
  macOS or Windows now says this computer can't hold the name and points to
  Download or renaming it first. The notes inside such a folder name the
  folder to rename (#7868).
