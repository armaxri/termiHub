### Fixed

- Recent sessions: Save as connection… now opens the connection editor,
  filled in from the session: type, host, port, user, sign-in method and key
  path. It has the editor's Test, jump hosts and every sign-in method. Before,
  a separate small form offered only Password, Key and Agent, and Key saved no
  key path, so the connection fell back to the default key (#10235).
- A failed connect of a session that was never saved (a quick connect or a
  Recent entry) now offers "Edit as connection…" beside Retry, on terminal,
  remote desktop and file browser tabs. It opens the same filled-in editor on
  the field that most likely needs fixing, so the target is fixed and saved
  without retyping it (#10235).
- Edit connection after a missing or unusable SSH key now puts the cursor in
  the Key path field again (#10235).
