### Changed

- The crossed octagon of an error that fills a pane or a dialog is red instead of grey: the file
  browser's "couldn't connect" view and a failed read in the "Import from `~/.ssh/config`", bulk
  SSH import, SSH connection import, PuTTY and MobaXterm import dialogs (#8242).
- Remote desktop ▸ Upload to folder: a folder listing that failed shows a red octagon, and its
  message is no longer grey, so it no longer looks like the neutral "Listing folders…" line (#8243).
- Every other failure octagon and warning triangle that took its surroundings' colour now shows in
  its meaning's colour too, among them an agent's "Update required" badge and a settings warning
  notice (#8242).
