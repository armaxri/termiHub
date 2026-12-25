### Changed

- Services: a failed or unlinked SSH tunnel or file server now says why under
  its row, without hovering, with the step that fixes it as a button ("Edit
  connection", "Review key", "Change the port"; Retry when nothing else helps).
  The connection editor's SSH tunnels section shows the same line. It looks and
  works like the reason line of agents and monitors (#8787).
