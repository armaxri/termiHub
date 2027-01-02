### Changed

- **Output ▸ Save to file…** confirms with the same notice as a stopped session log: the saved
  file's name and path, **Open** (in termiHub's editor) and **Show in folder**, instead of a
  dialog asking whether to open the file. If the file cannot be written (a full disk, no
  permission), a notice says why and offers **Retry**, which asks again on the same file. An
  empty terminal says "Nothing to save yet" instead of doing nothing. The proposed file name is
  the tab's name and the time, such as `web-20261205-090407.txt`, not `terminal-output.txt`.

### Removed

- **Settings → Editor → Open saved file in tab**. Save to file no longer asks, so there is
  nothing to switch off; a value saved by an older version is ignored.
