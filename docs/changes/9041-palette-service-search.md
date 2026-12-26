### Fixed

- Command palette: searching for a kind of service ("tunnel", "file server")
  lists each service once, by its main action, above settings and the ways to
  make a new one. Before, each tunnel took three rows and a loosely matching
  setting came first, so only one of nine tunnels was visible. Typing a
  service's name still lists all its actions, and typing a verb ("copy service
  address") lists that action of every service (#9041).
