### Fixed

- Deleting a connection that SSH tunnels use now always asks first and names the tunnels, the way
  it does for jump hosts. It also says when one of those tunnels is running and will stop. Before,
  the confirm left tunnels out, and with "Ask before deletes" off the connection went without a
  word.
