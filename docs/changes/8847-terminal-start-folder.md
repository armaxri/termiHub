<!-- system-test-gap: #8942 no real-app test opens New terminal in the current folder or Open a terminal here yet -->

### Added

- New terminal starts in the folder of the terminal you are in (#8847), as Terminal.app does,
  when that terminal is a local or WSL shell whose folder termiHub knows. **Settings → General →
  New terminal starts in** switches between **Folder of the current terminal** (the default) and
  **Home folder**. A workspace's default directory still comes first for a local shell.
- The file browser offers **Open a terminal here** in its ⋯ menu and in each folder's menu. On
  this computer it opens New terminal in that folder, also with no terminal open; on an SSH
  connection it opens another session of that saved connection in the folder.
