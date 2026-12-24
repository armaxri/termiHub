### Changed

- Connections: the "Changed connection not yet confirmed" and "Imported connection not yet
  confirmed" prompts now offer **Edit connection** and **Close tab** beside **Confirm and
  connect** (#8466). Neither connects or confirms anything. The type shows its display name and
  icon (SSH, not `ssh`), values are left-aligned after their labels, only commands use
  monospace, and long values wrap at spaces and at a path's or URL's joints, never inside a
  word. The command row is labelled "Runs" and other effects, such as a forwarded SSH agent,
  "Also".
