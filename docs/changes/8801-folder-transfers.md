### Added

- A folder's right-click menu in the file browser now has **Download…**: pick a
  folder on this computer and the whole folder is copied into it.
- The file browser header has **Upload folder…** next to **Upload files…**, so a
  folder can be uploaded without dragging it from the system file manager.

<!-- system-test-gap: #8853 needs a stubbed folder picker against the SFTP fixture; covered by vitest FileBrowser multi-download, agent-session, multi-upload and useSessionFileSystem tests -->

### Changed

- **Download… (N items)** asks once for a target folder instead of opening one
  Save dialog per item. Names the folder already holds are asked about in one
  question for all of them (skip, keep both, replace, or choose for each), as
  for an upload. A single file still opens **Save as**.
- The drop overlay names where a drop lands: "Drop to upload to **releases** on
  **Build Box**", or "Drop to copy to **releases**" on this computer.
