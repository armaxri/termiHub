### Fixed

- Services: when an agent can't start a file server, tunnel or monitor, its row now reads as the
  same failure does on this computer and names the machine, for example "Port 2121 is already in
  use on Edge gateway." or "The folder ~/firmware does not exist on Edge gateway." (#9038). Any
  other refusal reads "Edge gateway could not start it: …" without the internal
  "Remote agent error:" text.
