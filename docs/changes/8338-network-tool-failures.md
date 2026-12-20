### Fixed

- Network tools: a rejected input now says what is wrong in the backend's own
  words (for example "Invalid CIDR '192.168.1.0/33': …"), and the field it
  belongs to is marked and focused, with an "Edit …" button beside the message.
- Network tools: a permission failure names the machine and whose rights are
  missing and no longer advises running termiHub as administrator. When open
  ports cannot be listed, the message says none can be listed, and no earlier
  list stays on screen under it.
- Network tools: a failed run shows the app's shared notice with the failure
  icon (a permission limit as an amber warning), Wake-on-LAN included.
