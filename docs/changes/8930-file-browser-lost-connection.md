### Fixed

- Files: when the SSH, Docker, FTP or agent session behind the file browser drops, the browser now
  says so. A line under the toolbar reads "Reconnecting to …" while it reconnects, or "The
  connection to … was lost." with a Reconnect button, the same as in the file editor. The last
  listing is dimmed as last known, changes and uploads are disabled with the reason, a listing
  that failed for a lost connection offers "Reconnect and retry", and the folder is listed again
  once the session is back (#8930).
