### Changed

- Connection editor: the SSH page reads in task order (#8890). "Set up SSH agent" now sits right
  under Method when Method is SSH agent, the jump host and SSH tunnels follow Authentication,
  "Forward SSH agent" sits beside X11 forwarding in Advanced, and Details comes last. In the Jump
  host section, the helper is now called "Fill chain from ~/.ssh/config…" and shows only while
  jump hosts are on.
